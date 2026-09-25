from fastapi import FastAPI, HTTPException, Header, UploadFile, File
from fastapi.middleware.cors import CORSMiddleware
from pydantic import BaseModel, Field
from supabase import create_client, Client, ClientOptions
from dotenv import load_dotenv
from sentence_transformers import SentenceTransformer
from typing import Optional, Any
import os
import uuid
import re
import httpx
import math

load_dotenv()

SUPABASE_URL = os.environ.get("SUPABASE_URL")
SUPABASE_ANON_KEY = os.environ.get("SUPABASE_ANON_KEY")
SUPABASE_SERVICE_KEY = os.environ.get("SUPABASE_SERVICE_KEY")

if not SUPABASE_URL or not SUPABASE_ANON_KEY:
    raise RuntimeError("SUPABASE_URL and SUPABASE_ANON_KEY are required.")

supabase: Client = create_client(
    SUPABASE_URL,
    SUPABASE_ANON_KEY
)

admin_client: Optional[Client] = None
if SUPABASE_SERVICE_KEY:
    admin_client = create_client(
        SUPABASE_URL,
        SUPABASE_SERVICE_KEY
    )

embedding_model = None


def get_embedding_model():
    global embedding_model

    if embedding_model is None:
        embedding_model = SentenceTransformer("all-MiniLM-L6-v2")

    return embedding_model

app = FastAPI(title="MemoryLink API")

app.add_middleware(
    CORSMiddleware,
    allow_origins=["*"],
    allow_credentials=True,
    allow_methods=["*"],
    allow_headers=["*"],
)


# =========================================================
# CONFIG
# =========================================================

MIN_RELEVANCE_SCORE = float(
    os.environ.get("MIN_RELEVANCE_SCORE", "0.25")
)

MAX_SEARCH_RESULTS = int(
    os.environ.get("MAX_SEARCH_RESULTS", "5")
)

OLLAMA_ENDPOINT = os.environ.get(
    "OLLAMA_ENDPOINT",
    "http://127.0.0.1:11434/api/chat"
)

OLLAMA_MODEL = os.environ.get(
    "OLLAMA_MODEL",
    "llama3.2:3b"
)

GB_LIMIT_BYTES = 1024 * 1024 * 1024


# =========================================================
# REQUEST MODELS
# =========================================================

class SignupRequest(BaseModel):
    email: str
    password: str


class LoginRequest(BaseModel):
    email: str
    password: str


class EntryRequest(BaseModel):
    date: str
    story: str
    keywords: list[str] = Field(default_factory=list)
    people: list[str] = Field(default_factory=list)

    title: Optional[str] = None
    timestamp: Optional[str] = None
    mood: Optional[str] = None
    context: Optional[str] = None
    location: Optional[str] = None
    tags: list[str] = Field(default_factory=list)
    emojis: list[str] = Field(default_factory=list)
    stickers: list[str] = Field(default_factory=list)


class EntryUpdateRequest(BaseModel):
    title: Optional[str] = None
    story: Optional[str] = None
    date: Optional[str] = None
    timestamp: Optional[str] = None
    mood: Optional[str] = None
    context: Optional[str] = None
    location: Optional[str] = None
    keywords: Optional[list[str]] = None
    people: Optional[list[str]] = None
    tags: Optional[list[str]] = None
    emojis: Optional[list[str]] = None
    stickers: Optional[list[str]] = None


class LinkRequest(BaseModel):
    target_entry_id: str


# =========================================================
# HELPERS
# =========================================================

def get_authed_client(token: str) -> Client:
    return create_client(
        SUPABASE_URL,
        SUPABASE_ANON_KEY,
        options=ClientOptions(
            headers={
                "Authorization": f"Bearer {token}"
            }
        )
    )


def get_current_user(
    authorization: str = Header(None)
):
    if (
        not authorization
        or not authorization.startswith("Bearer ")
    ):
        raise HTTPException(
            status_code=401,
            detail="Missing or invalid Authorization header"
        )

    token = authorization.replace(
        "Bearer ",
        "",
        1
    ).strip()

    try:
        user_response = supabase.auth.get_user(token)

        if not user_response.user:
            raise ValueError("No authenticated user")

        return user_response.user, token

    except Exception:
        raise HTTPException(
            status_code=401,
            detail="Invalid or expired token"
        )


def clean_text(value: Any, limit: int = 20000) -> str:
    value = str(value or "")

    # Remove HTML/script-like markup before persistence.
    value = re.sub(
        r"<[^>]*>",
        "",
        value
    )

    value = re.sub(
        r"javascript\s*:",
        "",
        value,
        flags=re.IGNORECASE
    )

    return value.strip()[:limit]


def clean_list(values: Optional[list[str]]) -> list[str]:
    if not values:
        return []

    result = []

    for value in values:
        cleaned = clean_text(value, 500)

        if cleaned and cleaned not in result:
            result.append(cleaned)

    return result[:100]


def similarity_value(row: dict) -> float:
    raw = row.get("similarity", row.get("score", 0)) or 0

    try:
        score = float(raw)
    except Exception:
        return 0.0

    if score > 1:
        score /= 100

    return max(0.0, min(score, 1.0))


def ensure_owned_entry(
    user_client: Client,
    entry_id: str,
    user_id: str
) -> dict:
    result = (
        user_client
        .table("entries")
        .select("*")
        .eq("id", entry_id)
        .eq("user_id", user_id)
        .limit(1)
        .execute()
    )

    if not result.data:
        raise HTTPException(
            status_code=404,
            detail="Memory not found"
        )

    return result.data[0]


def safe_optional_update(
    user_client: Client,
    entry_id: str,
    user_id: str,
    values: dict
):
    """
    Compatibility helper.

    Existing installations may still have only:
    date, keywords, story, embedding, photo_url,
    voice_note_url.

    New optional metadata columns are attempted one at a time.
    A missing optional column does not destroy the working
    legacy memory flow.
    """
    for key, value in values.items():
        try:
            (
                user_client
                .table("entries")
                .update({key: value})
                .eq("id", entry_id)
                .eq("user_id", user_id)
                .execute()
            )
        except Exception:
            # The column may not exist yet.
            # Do not expose database details to the user.
            continue


def build_search_text(
    query: str,
    mood: Optional[str] = None
) -> str:
    parts = [clean_text(query, 2000)]

    if mood:
        parts.append(clean_text(mood, 100))

    # Semantic mood aliases.
    mood_aliases = {
        "happy": "happy joyful good cheerful excited loved",
        "sad": "sad unhappy sorrow lonely upset",
        "angry": "angry mad frustrated annoyed",
        "calm": "calm peaceful relaxed quiet",
        "excited": "excited thrilled energetic happy",
        "neutral": "neutral ordinary normal",
        "anxious": "anxious worried nervous afraid",
        "loved": "loved affection caring relationship"
    }

    query_lower = query.lower()

    for mood_name, aliases in mood_aliases.items():
        if mood_name in query_lower:
            parts.append(aliases)

    return " ".join(parts)


async def ollama_summary(
    query: str,
    results: list[dict]
) -> Optional[str]:
    if not results:
        return None

    limited = results[:MAX_SEARCH_RESULTS]

    prompt_rows = []

    for row in limited:
        prompt_rows.append({
            "title": row.get("title", "Memory"),
            "content": row.get("story", ""),
            "date": row.get("date", ""),
            "mood": row.get("mood", ""),
            "people": row.get("people", [])
        })

    payload = {
        "model": OLLAMA_MODEL,
        "stream": False,
        "messages": [
            {
                "role": "system",
                "content": (
                    "You summarize personal memories. "
                    "Use only the supplied information. "
                    "Do not invent people, dates, places, or events. "
                    "Keep the result warm and concise in 1-3 sentences."
                )
            },
            {
                "role": "user",
                "content": (
                    f"User recall query: {query}\n"
                    f"Relevant memories:\n{prompt_rows}"
                )
            }
        ]
    }

    try:
        async with httpx.AsyncClient(timeout=12) as client:
            response = await client.post(
                OLLAMA_ENDPOINT,
                json=payload
            )

        if response.status_code != 200:
            return None

        data = response.json()

        return (
            data.get("message", {}).get("content")
            or data.get("response")
        )

    except Exception:
        # Ollama is optional. Search must keep working without it.
        return None


def validate_media(
    file: UploadFile,
    allowed_prefix: str,
    max_bytes: int
):
    if not file.filename:
        raise HTTPException(
            status_code=400,
            detail="A file is required"
        )

    content_type = (
        file.content_type or ""
    ).lower()

    if not content_type.startswith(
        allowed_prefix
    ):
        raise HTTPException(
            status_code=400,
            detail=f"Invalid {allowed_prefix.rstrip('/')} file"
        )


async def read_limited_file(
    file: UploadFile,
    max_bytes: int
) -> bytes:
    data = await file.read(
        max_bytes + 1
    )

    if len(data) > max_bytes:
        raise HTTPException(
            status_code=413,
            detail="Uploaded file is too large"
        )

    return data


# =========================================================
# BASIC ROUTES
# =========================================================

@app.get("/")
def read_root():
    return {
        "message": "Backend is running",
        "service": "MemoryLink"
    }


@app.get("/test-connection")
def test_connection():
    try:
        response = (
            supabase
            .table("entries")
            .select("id")
            .limit(1)
            .execute()
        )

        return {
            "status": "connected",
            "data": response.data
        }

    except Exception:
        return {
            "status": "error",
            "message": "Database connection failed"
        }


# =========================================================
# AUTH
# =========================================================

@app.post("/signup")
def signup(payload: SignupRequest):
    try:
        result = supabase.auth.sign_up({
            "email": payload.email,
            "password": payload.password
        })

        return {
            "status": "success",
            "user": result.user
        }

    except Exception:
        raise HTTPException(
            status_code=400,
            detail="Could not create account"
        )


@app.post("/login")
def login(payload: LoginRequest):
    try:
        result = (
            supabase
            .auth
            .sign_in_with_password({
                "email": payload.email,
                "password": payload.password
            })
        )

        if not result.session:
            raise HTTPException(
                status_code=401,
                detail="Login did not create a session"
            )

        return {
            "status": "success",
            "access_token": result.session.access_token,
            "user": result.user
        }

    except HTTPException:
        raise

    except Exception:
        raise HTTPException(
            status_code=401,
            detail="Invalid email or password"
        )


@app.get("/me")
def read_me(
    authorization: str = Header(None)
):
    user, _ = get_current_user(
        authorization
    )

    return {
        "status": "success",
        "user_id": user.id,
        "email": user.email
    }


# =========================================================
# CREATE / READ MEMORIES
# =========================================================

@app.post("/entries")
def create_entry(
    payload: EntryRequest,
    authorization: str = Header(None)
):
    user, token = get_current_user(
        authorization
    )

    user_client = get_authed_client(
        token
    )

    story = clean_text(
        payload.story
    )

    if not story:
        raise HTTPException(
            status_code=400,
            detail="Memory content is required"
        )

    keywords = clean_list(
        payload.keywords
    )

    people = clean_list(
        payload.people
    )

    tags = clean_list(
        payload.tags
    )

    embedding_text = " ".join(
        [
            story,
            clean_text(payload.title or ""),
            clean_text(payload.context or payload.location or ""),
            clean_text(payload.mood or ""),
            " ".join(keywords),
            " ".join(people),
            " ".join(tags)
        ]
    )

    try:
        embedding_vector = (
            get_embedding_model()
            .encode(embedding_text)
            .tolist()
        )
    except Exception:
        raise HTTPException(
            status_code=500,
            detail="Could not create memory embedding"
        )

    # Preserve the original schema.
    base_record = {
        "user_id": user.id,
        "date": clean_text(payload.date, 100),
        "keywords": keywords,
        "story": story,
        "embedding": embedding_vector
    }

    try:
        entry_result = (
            user_client
            .table("entries")
            .insert(base_record)
            .execute()
        )

        if not entry_result.data:
            raise RuntimeError("No entry returned")

        new_entry = entry_result.data[0]

    except Exception:
        raise HTTPException(
            status_code=500,
            detail="Could not save memory"
        )

    entry_id = new_entry["id"]

    # Optional new metadata. These updates are compatible
    # with an installation that has the corresponding columns.
    safe_optional_update(
        user_client,
        entry_id,
        user.id,
        {
            "title": clean_text(payload.title, 300),
            "timestamp": clean_text(payload.timestamp, 100),
            "mood": clean_text(payload.mood, 100),
            "context": clean_text(
                payload.context or payload.location,
                1000
            ),
            "location": clean_text(
                payload.location,
                1000
            ),
            "tags": tags,
            "emojis": clean_list(payload.emojis),
            "stickers": clean_list(payload.stickers)
        }
    )

    # Preserve the existing people/entry_people relationship.
    linked_people = []

    for name in people:
        try:
            existing = (
                user_client
                .table("people")
                .select("*")
                .eq("name", name)
                .eq("user_id", user.id)
                .limit(1)
                .execute()
            )

            if existing.data:
                person_id = existing.data[0]["id"]

            else:
                new_person = (
                    user_client
                    .table("people")
                    .insert({
                        "user_id": user.id,
                        "name": name
                    })
                    .execute()
                )

                person_id = new_person.data[0]["id"]

            # Avoid duplicate person links.
            already_linked = (
                user_client
                .table("entry_people")
                .select("entry_id")
                .eq("entry_id", entry_id)
                .eq("person_id", person_id)
                .limit(1)
                .execute()
            )

            if not already_linked.data:
                (
                    user_client
                    .table("entry_people")
                    .insert({
                        "entry_id": entry_id,
                        "person_id": person_id
                    })
                    .execute()
                )

            linked_people.append(name)

        except Exception:
            # People support must not destroy the memory itself.
            continue

    return {
        "status": "success",
        "entry": new_entry,
        "people_tagged": linked_people
    }


@app.get("/my-entries")
def my_entries(
    authorization: str = Header(None),
    page: int = 1,
    limit: int = 20
):
    user, token = get_current_user(
        authorization
    )

    page = max(1, page)
    limit = min(
        max(1, limit),
        100
    )

    start = (page - 1) * limit
    end = start + limit - 1

    user_client = get_authed_client(
        token
    )

    try:
        response = (
            user_client
            .table("entries")
            .select("*")
            .eq("user_id", user.id)
            .range(start, end)
            .execute()
        )

        return {
            "status": "success",
            "page": page,
            "limit": limit,
            "data": response.data
        }

    except Exception:
        raise HTTPException(
            status_code=500,
            detail="Could not load memories"
        )


# =========================================================
# UPDATE MEMORY
# =========================================================

@app.patch("/entries/{entry_id}")
def update_entry(
    entry_id: str,
    payload: EntryUpdateRequest,
    authorization: str = Header(None)
):
    user, token = get_current_user(
        authorization
    )

    user_client = get_authed_client(
        token
    )

    ensure_owned_entry(
        user_client,
        entry_id,
        user.id
    )

    if payload.story is not None:
        story = clean_text(
            payload.story
        )

        if not story:
            raise HTTPException(
                status_code=400,
                detail="Memory content cannot be empty"
            )
    else:
        story = None

    keywords = (
        clean_list(payload.keywords)
        if payload.keywords is not None
        else None
    )

    people = (
        clean_list(payload.people)
        if payload.people is not None
        else None
    )

    update_data = {}

    if story is not None:
        update_data["story"] = story

    if payload.date is not None:
        update_data["date"] = clean_text(
            payload.date,
            100
        )

    if keywords is not None:
        update_data["keywords"] = keywords

    # Rebuild embedding if semantic content changed.
    if (
        story is not None
        or keywords is not None
        or payload.title is not None
        or payload.context is not None
        or payload.location is not None
        or payload.mood is not None
    ):
        old = ensure_owned_entry(
            user_client,
            entry_id,
            user.id
        )

        text_for_embedding = " ".join(
            [
                story
                if story is not None
                else old.get("story", ""),

                clean_text(
                    payload.title or ""
                ),

                clean_text(
                    payload.context
                    or payload.location
                    or ""
                ),

                clean_text(
                    payload.mood or ""
                ),

                " ".join(
                    keywords
                    if keywords is not None
                    else old.get("keywords", [])
                    or []
                )
            ]
        )

        update_data["embedding"] = (
            get_embedding_model()
            .encode(text_for_embedding)
            .tolist()
        )

    if update_data:
        try:
            (
                user_client
                .table("entries")
                .update(update_data)
                .eq("id", entry_id)
                .eq("user_id", user.id)
                .execute()
            )

        except Exception:
            raise HTTPException(
                status_code=500,
                detail="Could not update memory"
            )

    # New metadata fields are attempted individually so legacy
    # installations continue to work.
    optional_values = {
        "title": (
            clean_text(payload.title, 300)
            if payload.title is not None
            else None
        ),
        "timestamp": (
            clean_text(payload.timestamp, 100)
            if payload.timestamp is not None
            else None
        ),
        "mood": (
            clean_text(payload.mood, 100)
            if payload.mood is not None
            else None
        ),
        "context": (
            clean_text(payload.context, 1000)
            if payload.context is not None
            else None
        ),
        "location": (
            clean_text(payload.location, 1000)
            if payload.location is not None
            else None
        ),
        "tags": (
            clean_list(payload.tags)
            if payload.tags is not None
            else None
        ),
        "emojis": (
            clean_list(payload.emojis)
            if payload.emojis is not None
            else None
        ),
        "stickers": (
            clean_list(payload.stickers)
            if payload.stickers is not None
            else None
        )
    }

    safe_optional_update(
        user_client,
        entry_id,
        user.id,
        {
            k: v
            for k, v in optional_values.items()
            if v is not None
        }
    )

    # Replace people relationship if people were supplied.
    if people is not None:

        try:
            (
                user_client
                .table("entry_people")
                .delete()
                .eq("entry_id", entry_id)
                .execute()
            )
        except Exception:
            pass

        for name in people:
            try:
                existing = (
                    user_client
                    .table("people")
                    .select("id")
                    .eq("name", name)
                    .eq("user_id", user.id)
                    .limit(1)
                    .execute()
                )

                if existing.data:
                    person_id = existing.data[0]["id"]

                else:
                    created = (
                        user_client
                        .table("people")
                        .insert({
                            "user_id": user.id,
                            "name": name
                        })
                        .execute()
                    )

                    person_id = created.data[0]["id"]

                (
                    user_client
                    .table("entry_people")
                    .insert({
                        "entry_id": entry_id,
                        "person_id": person_id
                    })
                    .execute()
                )

            except Exception:
                continue

    updated = ensure_owned_entry(
        user_client,
        entry_id,
        user.id
    )

    return {
        "status": "success",
        "entry": updated
    }


# =========================================================
# DELETE MEMORY
# =========================================================

@app.delete("/entries/{entry_id}")
def delete_entry(
    entry_id: str,
    authorization: str = Header(None)
):
    user, token = get_current_user(
        authorization
    )

    user_client = get_authed_client(
        token
    )

    entry = ensure_owned_entry(
        user_client,
        entry_id,
        user.id
    )

    # Remove relationship rows first.
    try:
        (
            user_client
            .table("entry_people")
            .delete()
            .eq("entry_id", entry_id)
            .execute()
        )
    except Exception:
        pass

    # Remove media objects if they were stored in the
    # existing buckets.
    for bucket in ["photos", "voice-notes"]:
        try:
            files = (
                admin_client
                .storage
                .from_(bucket)
                .list(user.id)
                if admin_client
                else []
            )

            paths = [
                f"{user.id}/{f.get('name')}"
                for f in files
                if f.get("name")
                and str(entry_id) in f.get("name", "")
            ]

            if paths and admin_client:
                admin_client.storage.from_(
                    bucket
                ).remove(paths)

        except Exception:
            pass

    try:
        (
            user_client
            .table("entries")
            .delete()
            .eq("id", entry_id)
            .eq("user_id", user.id)
            .execute()
        )

    except Exception:
        raise HTTPException(
            status_code=500,
            detail="Could not delete memory"
        )

    return {
        "status": "success",
        "deleted_id": entry_id
    }


# =========================================================
# PHOTO UPLOAD / REPLACE
# =========================================================

@app.post("/entries/{entry_id}/upload-photo")
async def upload_photo(
    entry_id: str,
    authorization: str = Header(None),
    file: UploadFile = File(...)
):
    user, token = get_current_user(
        authorization
    )

    user_client = get_authed_client(
        token
    )

    ensure_owned_entry(
        user_client,
        entry_id,
        user.id
    )

    validate_media(
        file,
        "image/",
        10 * 1024 * 1024
    )

    file_bytes = await read_limited_file(
        file,
        10 * 1024 * 1024
    )

    ext = (
        os.path.splitext(
            file.filename
        )[1]
        .lower()
        or ".bin"
    )

    path = (
        f"{user.id}/"
        f"{entry_id}_"
        f"{uuid.uuid4()}"
        f"{ext}"
    )

    try:
        (
            user_client
            .storage
            .from_("photos")
            .upload(
                path,
                file_bytes,
                {
                    "content-type":
                        file.content_type
                }
            )
        )

        public_url = (
            user_client
            .storage
            .from_("photos")
            .get_public_url(path)
        )

        result = (
            user_client
            .table("entries")
            .update({
                "photo_url": public_url
            })
            .eq("id", entry_id)
            .eq("user_id", user.id)
            .execute()
        )

        return {
            "status": "success",
            "photo_url": public_url,
            "entry": (
                result.data[0]
                if result.data
                else None
            )
        }

    except Exception:
        raise HTTPException(
            status_code=500,
            detail="Could not upload photo"
        )


@app.delete("/entries/{entry_id}/photo")
def delete_photo(
    entry_id: str,
    authorization: str = Header(None)
):
    user, token = get_current_user(
        authorization
    )

    user_client = get_authed_client(
        token
    )

    entry = ensure_owned_entry(
        user_client,
        entry_id,
        user.id
    )

    photo_url = entry.get(
        "photo_url"
    )

    if photo_url and admin_client:
        try:
            marker = f"{user.id}/"

            if marker in photo_url:
                path = photo_url.split(
                    marker,
                    1
                )[1]

                admin_client.storage \
                    .from_("photos") \
                    .remove([
                        f"{user.id}/{path}"
                    ])
        except Exception:
            pass

    try:
        result = (
            user_client
            .table("entries")
            .update({
                "photo_url": None
            })
            .eq("id", entry_id)
            .eq("user_id", user.id)
            .execute()
        )

        return {
            "status": "success",
            "entry": (
                result.data[0]
                if result.data
                else None
            )
        }

    except Exception:
        raise HTTPException(
            status_code=500,
            detail="Could not delete photo"
        )


# =========================================================
# VOICE UPLOAD / DELETE
# =========================================================

@app.post("/entries/{entry_id}/upload-voice")
async def upload_voice(
    entry_id: str,
    authorization: str = Header(None),
    file: UploadFile = File(...)
):
    user, token = get_current_user(
        authorization
    )

    user_client = get_authed_client(
        token
    )

    ensure_owned_entry(
        user_client,
        entry_id,
        user.id
    )

    validate_media(
        file,
        "audio/",
        25 * 1024 * 1024
    )

    file_bytes = await read_limited_file(
        file,
        25 * 1024 * 1024
    )

    ext = (
        os.path.splitext(
            file.filename
        )[1]
        .lower()
        or ".webm"
    )

    path = (
        f"{user.id}/"
        f"{entry_id}_"
        f"{uuid.uuid4()}"
        f"{ext}"
    )

    try:
        (
            user_client
            .storage
            .from_("voice-notes")
            .upload(
                path,
                file_bytes,
                {
                    "content-type":
                        file.content_type
                }
            )
        )

        public_url = (
            user_client
            .storage
            .from_("voice-notes")
            .get_public_url(path)
        )

        result = (
            user_client
            .table("entries")
            .update({
                "voice_note_url":
                    public_url
            })
            .eq("id", entry_id)
            .eq("user_id", user.id)
            .execute()
        )

        return {
            "status": "success",
            "voice_note_url": public_url,
            "entry": (
                result.data[0]
                if result.data
                else None
            )
        }

    except Exception:
        raise HTTPException(
            status_code=500,
            detail="Could not upload voice note"
        )


@app.delete("/entries/{entry_id}/voice")
def delete_voice(
    entry_id: str,
    authorization: str = Header(None)
):
    user, token = get_current_user(
        authorization
    )

    user_client = get_authed_client(
        token
    )

    entry = ensure_owned_entry(
        user_client,
        entry_id,
        user.id
    )

    voice_url = entry.get(
        "voice_note_url"
    )

    if voice_url and admin_client:
        try:
            marker = f"{user.id}/"

            if marker in voice_url:
                path = voice_url.split(
                    marker,
                    1
                )[1]

                admin_client.storage \
                    .from_("voice-notes") \
                    .remove([
                        f"{user.id}/{path}"
                    ])
        except Exception:
            pass

    try:
        result = (
            user_client
            .table("entries")
            .update({
                "voice_note_url": None
            })
            .eq("id", entry_id)
            .eq("user_id", user.id)
            .execute()
        )

        return {
            "status": "success",
            "entry": (
                result.data[0]
                if result.data
                else None
            )
        }

    except Exception:
        raise HTTPException(
            status_code=500,
            detail="Could not delete voice note"
        )


# =========================================================
# LINKED MEMORIES
# =========================================================

@app.post("/entries/{entry_id}/link")
def link_memory(
    entry_id: str,
    payload: LinkRequest,
    authorization: str = Header(None)
):
    user, token = get_current_user(
        authorization
    )

    if entry_id == payload.target_entry_id:
        raise HTTPException(
            status_code=400,
            detail="A memory cannot link to itself"
        )

    user_client = get_authed_client(
        token
    )

    ensure_owned_entry(
        user_client,
        entry_id,
        user.id
    )

    ensure_owned_entry(
        user_client,
        payload.target_entry_id,
        user.id
    )

    # The current project only has:
    # entries, people, entry_people.
    #
    # We intentionally do not invent a new table here.
    # If `memory_links` exists, use it.
    # Otherwise return a clear migration-required error.

    try:
        existing = (
            user_client
            .table("memory_links")
            .select("*")
            .eq("source_entry_id", entry_id)
            .eq("target_entry_id", payload.target_entry_id)
            .limit(1)
            .execute()
        )

        if existing.data:
            return {
                "status": "success",
                "message": "Memory already linked"
            }

        (
            user_client
            .table("memory_links")
            .insert({
                "user_id": user.id,
                "source_entry_id": entry_id,
                "target_entry_id":
                    payload.target_entry_id
            })
            .execute()
        )

        # Bidirectional relationship.
        reverse = (
            user_client
            .table("memory_links")
            .select("*")
            .eq(
                "source_entry_id",
                payload.target_entry_id
            )
            .eq(
                "target_entry_id",
                entry_id
            )
            .limit(1)
            .execute()
        )

        if not reverse.data:
            (
                user_client
                .table("memory_links")
                .insert({
                    "user_id": user.id,
                    "source_entry_id":
                        payload.target_entry_id,
                    "target_entry_id":
                        entry_id
                })
                .execute()
            )

        return {
            "status": "success",
            "message": "Memories linked"
        }

    except Exception:
        raise HTTPException(
            status_code=501,
            detail=(
                "Memory links require the memory_links "
                "table. The existing entries/people/"
                "entry_people schema does not provide "
                "a safe place to persist this relationship."
            )
        )


@app.get("/entries/{entry_id}/links")
def get_links(
    entry_id: str,
    authorization: str = Header(None)
):
    user, token = get_current_user(
        authorization
    )

    user_client = get_authed_client(
        token
    )

    ensure_owned_entry(
        user_client,
        entry_id,
        user.id
    )

    try:
        links = (
            user_client
            .table("memory_links")
            .select(
                "target_entry_id"
            )
            .eq(
                "source_entry_id",
                entry_id
            )
            .eq(
                "user_id",
                user.id
            )
            .execute()
        )

        ids = [
            row["target_entry_id"]
            for row in links.data
            if row.get("target_entry_id")
        ]

        if not ids:
            return {
                "status": "success",
                "links": []
            }

        memories = (
            user_client
            .table("entries")
            .select("*")
            .eq("user_id", user.id)
            .in_("id", ids)
            .execute()
        )

        return {
            "status": "success",
            "links": memories.data
        }

    except Exception:
        raise HTTPException(
            status_code=501,
            detail=(
                "Memory links require the memory_links table."
            )
        )


# =========================================================
# SEMANTIC SEARCH
# =========================================================

@app.get("/search")
async def search_entries(
    query: str,
    authorization: str = Header(None),
    min_relevance: Optional[float] = None,
    max_results: Optional[int] = None
):
    user, token = get_current_user(
        authorization
    )

    user_client = get_authed_client(
        token
    )

    query = clean_text(
        query,
        2000
    )

    if not query:
        return {
            "status": "success",
            "query": "",
            "results": [],
            "summary": None
        }

    threshold = (
        MIN_RELEVANCE_SCORE
        if min_relevance is None
        else max(
            0.0,
            min(
                float(min_relevance),
                1.0
            )
        )
    )

    result_limit = (
        MAX_SEARCH_RESULTS
        if max_results is None
        else min(
            max(1, int(max_results)),
            50
        )
    )

    try:
        query_vector = (
            get_embedding_model()
            .encode(
                build_search_text(query)
            )
            .tolist()
        )

        response = (
            user_client
            .rpc(
                "match_entries",
                {
                    "query_embedding":
                        query_vector,

                    "match_user_id":
                        user.id,

                    "match_count":
                        result_limit
                }
            )
            .execute()
        )

        results = response.data or []

    except Exception:
        raise HTTPException(
            status_code=500,
            detail="Semantic search failed"
        )

    # Never expose weak matches.
    results = [
        row
        for row in results
        if similarity_value(row) >= threshold
    ]

    results.sort(
        key=similarity_value,
        reverse=True
    )

    results = results[
        :result_limit
    ]

    summary = await ollama_summary(
        query,
        results
    )

    return {
        "status": "success",
        "query": query,
        "results": results,
        "summary": summary,
        "min_relevance_score":
            threshold,
        "max_search_results":
            result_limit
    }


# =========================================================
# STORAGE USAGE
# =========================================================

def get_bucket_bytes(
    bucket_name: str
) -> int:
    if not admin_client:
        return 0

    total = 0

    try:
        folders = (
            admin_client
            .storage
            .from_(bucket_name)
            .list()
        )

        for folder in folders:

            name = folder.get(
                "name"
            )

            if not name:
                continue

            if folder.get("id") is None:

                files = (
                    admin_client
                    .storage
                    .from_(bucket_name)
                    .list(name)
                )

                for f in files:
                    total += (
                        f.get(
                            "metadata",
                            {}
                        ).get(
                            "size",
                            0
                        )
                        or 0
                    )

            else:

                total += (
                    folder.get(
                        "metadata",
                        {}
                    ).get(
                        "size",
                        0
                    )
                    or 0
                )

    except Exception:
        return total

    return total


@app.get("/storage-usage")
def storage_usage(
    authorization: str = Header(None)
):
    get_current_user(
        authorization
    )

    try:
        photos_bytes = get_bucket_bytes("photos")
        voice_bytes = get_bucket_bytes("voice-notes")

        used_bytes = photos_bytes + voice_bytes

        used_mb = round(
                used_bytes /
                (1024 * 1024),
                2
            )

        limit_mb = round(
                GB_LIMIT_BYTES /
                (1024 * 1024),
                2
            )

        percent_used = round(
                (
                    used_bytes /
                    GB_LIMIT_BYTES
                ) * 100,
                2
            )

        return {
            "status": "success",
            "used_mb": used_mb,
            "limit_mb": limit_mb,
            "percent_used": percent_used,
            "remaining_mb":
                round(
                    limit_mb - used_mb,
                    2
                )
        }

    except Exception:
        return {
            "status": "error",
            "message":
                "Could not calculate storage usage"
        }


# =========================================================
# ACCOUNT DELETION
# =========================================================

@app.delete("/account")
def delete_account(
    authorization: str = Header(None)
):
    user, token = get_current_user(
        authorization
    )

    if not admin_client:
        raise HTTPException(
            status_code=503,
            detail=(
                "Account deletion requires "
                "SUPABASE_SERVICE_KEY on the backend."
            )
        )

    user_client = get_authed_client(
        token
    )

    # Remove user's relationship rows.
    try:
        (
            user_client
            .table("entry_people")
            .delete()
            .execute()
        )
    except Exception:
        pass

    # Remove user's people.
    try:
        (
            user_client
            .table("people")
            .delete()
            .eq("user_id", user.id)
            .execute()
        )
    except Exception:
        pass

    # Remove user's entries.
    try:
        (
            user_client
            .table("entries")
            .delete()
            .eq("user_id", user.id)
            .execute()
        )
    except Exception:
        pass

    # Remove storage objects.
    for bucket in [
        "photos",
        "voice-notes"
    ]:
        try:
            files = (
                admin_client
                .storage
                .from_(bucket)
                .list(user.id)
            )

            paths = [
                f"{user.id}/{f['name']}"
                for f in files
                if f.get("name")
            ]

            if paths:
                (
                    admin_client
                    .storage
                    .from_(bucket)
                    .remove(paths)
                )

        except Exception:
            pass

    # Finally delete the Supabase Auth account.
    try:
        admin_client.auth.admin.delete_user(
            user.id
        )

    except Exception:
        raise HTTPException(
            status_code=500,
            detail="Could not delete account"
        )

    return {
        "status": "success",
        "message": "Account deleted"
    }


# =========================================================
# OPTIONAL ADMIN TELEMETRY PLACEHOLDER
# =========================================================

@app.get("/admin/telemetry")
def admin_telemetry(
    authorization: str = Header(None)
):
    """
    Intentionally disabled until an actual admin policy/table
    exists. Never expose all-user telemetry merely because a
    user possesses a valid login token.
    """
    get_current_user(
        authorization
    )

    raise HTTPException(
        status_code=501,
        detail=(
            "Admin telemetry requires an explicit "
            "admin authorization policy and telemetry table."
        )
    )