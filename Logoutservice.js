/* ============================================================
   MEMORYLINK — LOGOUT / SESSION SAFETY NET
   ------------------------------------------------------------
   Loaded before script.js. It does not own the logout button
   (script.js does that) — it just guards against a corrupted
   or expired local session before the app boots, so we never
   show the app shell with a token that Supabase already
   considers invalid.
   ============================================================ */

(function () {

  const STORAGE_KEY = "memorylink:token";

  window.MemoryLinkSession = {

    getToken() {
      try {
        return localStorage.getItem(STORAGE_KEY);
      } catch (error) {
        return null;
      }
    },

    setToken(token) {
      try {
        if (token) {
          localStorage.setItem(STORAGE_KEY, token);
        } else {
          localStorage.removeItem(STORAGE_KEY);
        }
      } catch (error) {
        // Storage may be unavailable (private mode, etc).
      }
    },

    clear() {
      try {
        localStorage.removeItem(STORAGE_KEY);
      } catch (error) {
        // Ignore.
      }
    }

  };

})();