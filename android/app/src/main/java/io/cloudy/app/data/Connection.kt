package io.cloudy.app.data

import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow

/**
 * Whether the signed-in server answers, as the app's own requests find it (Home's Server card, More → Server
 * connection). Every API call to that server reports here: any answer of the server counts as reached; no connection,
 * a reverse proxy's 502–504 while the server behind it is down, or an answer that is not Cloudy's ([ApiException.unreached])
 * counts as offline. Nothing is asked just for this.
 */
object Connection {
    enum class State { UNKNOWN, CONNECTED, OFFLINE }

    private val _state = MutableStateFlow(State.UNKNOWN)
    val state: StateFlow<State> = _state

    /** When the server last answered (milliseconds), 0 = not yet in this run of the app. */
    private val _lastContact = MutableStateFlow(0L)
    val lastContact: StateFlow<Long> = _lastContact

    /** The server's version, once More → Server connection has asked for it. */
    val version = MutableStateFlow<String?>(null)

    fun answered() {
        _lastContact.value = System.currentTimeMillis()
        _state.value = State.CONNECTED
    }

    fun failed() { _state.value = State.OFFLINE }

    /** Signed out: the next account starts from "not known yet". */
    fun reset() {
        _state.value = State.UNKNOWN
        _lastContact.value = 0
        version.value = null
    }
}
