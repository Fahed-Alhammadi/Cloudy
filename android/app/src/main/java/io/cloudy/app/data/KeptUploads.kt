package io.cloudy.app.data

import kotlinx.serialization.Serializable
import kotlinx.serialization.json.Json
import java.io.File
import java.util.UUID

/**
 * What is known of an upload the user started, kept on disk until the server has the file: Android ends an app that is
 * not on the screen when it likes, and the user may swipe it away. The next start of the app, or Android's job system
 * without it ([io.cloudy.app.work.UploadWorker]), goes on from here.
 */
@Serializable
data class KeptUpload(
    val id: String = UUID.randomUUID().toString(),
    /** Whose upload it is: never sent for another account. */
    val server: String,
    val user: String,
    val parentId: Long,
    /** The folder's name, for the Transfers screen. */
    val folder: String? = null,
    val uri: String,
    /** The name to store it under when it is not the file's own, and the name to show. */
    val name: String? = null,
    val shown: String? = null,
    val size: Long = -1,
    /** The app's own copy of its content (when the original can't be read by a later run of the app). */
    val copy: String? = null,
    /** The permission to read [uri] later that the app holds (the file's or its folder tree's address). */
    val grant: String? = null,
    /** The server's upload session, and whether its last chunk went out (then it may be stored already). */
    val session: String? = null,
    val last: Boolean = false,
    /** When that chunk went out (0: an older version of the app did not note it). */
    val lastAt: Long = 0,
    /** When it was sent together with other files (its answer may have been lost with the app), else 0. */
    val batch: Long = 0,
    val paused: Boolean = false,
    /** Why it failed; [again]: only for want of a connection, so it is tried again by itself. */
    val failed: String? = null,
    val again: Boolean = false,
    /**
     * A whole folder whose files are not listed yet ([uri] = its tree), the folder already made for it, and the name last
     * asked for (the app may have ended before the answer came).
     */
    val tree: Boolean = false,
    val top: Long = 0,
    val asked: String? = null,
    /** The order they were picked in: microseconds. */
    val at: Long = 0,
) {
    /** Goes on by itself when its account is signed in: neither paused nor failed for a reason of its own. */
    val waiting get() = !paused && (failed == null || again)

    /**
     * When its last chunk went out so long ago that the server's upload session has expired: "no such session" then no
     * longer means that the file was stored (the server forgets a session a day after its last chunk). Null: it still does.
     */
    fun unsureSince(now: Long): Long? =
        if (!last) null else (if (lastAt > 0) lastAt else at / 1000).takeIf { now - it > SURE_MS }
}

/** So long after its last chunk the server surely still knows an upload session (it drops them after a day). */
private const val SURE_MS = 20 * 60 * 60 * 1000L

/**
 * The notes ([KeptUpload]) as one small file each in [dir], and the copies in [copies]. Reads and writes the disk.
 *
 * They stay when the server ends the sign-in (the device was removed, the password reset), and go on once the same
 * account is signed in again ([of]). They go when the user signs out ([clear]) or another account signs in.
 */
class KeptUploads(private val dir: File) {
    val copies = File(dir, "copies")
    private val all = LinkedHashMap<String, KeptUpload>()
    private var seq = 0L
    private var cleaned = false
    private val json = Json { ignoreUnknownKeys = true }

    private fun file(id: String) = File(dir, "$id.json")

    /**
     * What an earlier run of the app or an ended sign-in left, in order. Copies nobody has a note of go, the first time
     * only: later on one may belong to an upload that is just being noted.
     */
    @Synchronized fun load(): List<KeptUpload> {
        val found = dir.listFiles().orEmpty().filter { it.name.endsWith(".json") }.mapNotNull { f ->
            runCatching { json.decodeFromString<KeptUpload>(f.readText()) }.getOrNull()?.takeIf { it.id == f.name.removeSuffix(".json") }
                ?: run { f.delete(); null }
        }.sortedBy { it.at }
        found.forEach { all[it.id] = it }
        val named = found.mapNotNull { it.copy?.let { c -> File(c).name } }.toSet()
        if (!cleaned) copies.listFiles().orEmpty().filter { it.name !in named }.forEach { it.delete() }
        cleaned = true
        return found
    }

    /**
     * [load], split: what goes on for the account signed in now, and what must go (another account's or server's, and the
     * files of a folder that was still being listed: its listing starts again).
     */
    fun of(server: String, user: String): Pair<List<KeptUpload>, List<KeptUpload>> {
        val all = load()
        val trees = all.filter { it.tree }.mapNotNull { it.grant }.toSet()
        return all.partition { it.user == user && Session.sameServer(it.server, server) && (it.tree || it.grant == null || it.grant !in trees) }
    }

    /** How many wait for their account to sign in again (the sign-in page says so; never which). */
    fun waiting(): Int = load().count { it.waiting }

    @Synchronized fun save(e: KeptUpload): KeptUpload {
        val kept = if (e.at != 0L) e else e.copy(at = maxOf(seq + 1, System.currentTimeMillis() * 1000).also { seq = it })
        write(kept)
        all[kept.id] = kept
        return kept
    }

    /** Changes the note [id]; nothing happens when it is gone (stored or cancelled meanwhile). */
    @Synchronized fun update(id: String, change: (KeptUpload) -> KeptUpload) {
        val old = all[id] ?: return
        val new = change(old)
        if (new == old) return
        write(new)
        all[id] = new
    }

    /** The upload is over. Answers its permission when no other upload needs that one any more. */
    @Synchronized fun drop(id: String): String? {
        val old = all.remove(id) ?: return null
        file(id).delete()
        old.copy?.let { File(it).delete() }
        return old.grant?.takeIf { g -> all.values.none { it.grant == g } }
    }

    /** The user signed out: all of them. Answers the permissions they held. */
    @Synchronized fun clear(): Set<String> {
        val grants = all.values.mapNotNull { it.grant }.toSet()
        all.clear()
        dir.deleteRecursively()
        return grants
    }

    /** A note is whole or not there: an app that ends while writing leaves no half one. */
    private fun write(e: KeptUpload) {
        dir.mkdirs()
        val tmp = File(dir, "${e.id}.tmp")
        tmp.writeText(json.encodeToString(KeptUpload.serializer(), e))
        if (!tmp.renameTo(file(e.id))) { tmp.delete(); throw java.io.IOException("Could not keep the upload") }
    }
}
