package io.cloudy.app.data

import android.content.Context
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.serialization.encodeToString
import kotlinx.serialization.json.Json

/** Persists the server address, device token and signed-in user in app-private storage. */
class Session(context: Context) {
    private val prefs = context.getSharedPreferences("session", Context.MODE_PRIVATE)
    private val json = Json { ignoreUnknownKeys = true }

    var server: String = prefs.getString("server", "") ?: ""
        private set
    // Read by OkHttp's threads on every request.
    @Volatile var token: String? = prefs.getString("token", null)
        private set

    private val _user = MutableStateFlow(prefs.getString("user", null)?.let { runCatching { json.decodeFromString<User>(it) }.getOrNull() })
    val user: StateFlow<User?> = _user

    val isLoggedIn get() = token != null && _user.value != null

    /**
     * Goes up at every sign-in and sign-out. Work that started under one account compares it before it shows or
     * keeps a result: an answer that arrives after signing out (and maybe in as someone else) is dropped.
     */
    @Volatile var generation = 0
        private set

    /**
     * Forgets what the screens kept of the account (transfers, cached lists): set by the app, run on the main thread.
     * True: the server ended the sign-in, so the uploads still waiting are kept for the next one.
     */
    var onSignOut: (byServer: Boolean) -> Unit = {}

    /** Server address and user id of the account signed in now (null when signed out): keys caches of one account. */
    val accountId: String? get() = _user.value?.let { "${normalize(server)}|${it.id}" }

    private fun accountKey(server: String, userId: String) = "${normalize(server)}|$userId"

    /**
     * True when a different account (or server) than the last one signed in on this phone: what that account kept
     * here (offline copies, photo backup) must not carry over to the new one.
     */
    fun isOtherAccount(server: String, userId: String): Boolean =
        prefs.getString("account", null)?.let { stored ->
            accountKey(stored.substringBeforeLast('|'), stored.substringAfterLast('|')) != accountKey(server, userId)
        } ?: false

    /** True when a different user than the last one signed in on this phone (on any server address). */
    fun isOtherUser(userId: String): Boolean =
        prefs.getString("account", null).let { it != null && it.substringAfterLast('|') != userId }

    fun signIn(server: String, token: String, user: User) {
        generation++
        this.server = server
        this.token = token
        prefs.edit().putString("server", server).putString("token", token).putString("user", json.encodeToString(user))
            .putString("account", accountKey(server, user.id)).apply()
        _user.value = user
    }

    fun updateUser(user: User) {
        prefs.edit().putString("user", json.encodeToString(user)).apply()
        _user.value = user
    }

    /**
     * Forgets the token on this phone; returns it so the caller can revoke it on the server in the background.
     * [byServer]: the server no longer takes the token; the user did not ask for it.
     */
    fun signOut(byServer: Boolean = false): String? {
        val old = token
        generation++
        onSignOut(byServer)
        ListCache.clear()
        Connection.reset()
        token = null
        prefs.edit().remove("token").remove("user").apply()
        _user.value = null
        return old
    }

    /** Last server address, pre-filled on the login screen. */
    val lastServer: String get() = prefs.getString("server", "") ?: ""

    companion object {
        /** The same server however it was typed: scheme and host in lower case, no default port, no trailing slash. */
        private fun normalize(server: String): String = runCatching {
            val u = java.net.URI(server.trim())
            val scheme = u.scheme.lowercase()
            val port = u.port.takeIf { it != -1 && !(scheme == "https" && it == 443) && !(scheme == "http" && it == 80) }
            "$scheme://${u.host.lowercase()}${port?.let { ":$it" } ?: ""}${(u.rawPath ?: "").trimEnd('/')}"
        }.getOrDefault(server.trim().trimEnd('/').lowercase())

        /** One server at two spellings of its address, also after a change from http to https. */
        fun sameServer(a: String, b: String) = normalize(a).substringAfter("://") == normalize(b).substringAfter("://")
    }
}
