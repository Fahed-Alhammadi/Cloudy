package io.cloudy.app.data

/**
 * In-memory cache of recently shown listings, so screens appear instantly (also when going back) and are
 * refreshed in the background. Also remembers nodes seen in listings, so a folder's title shows before
 * its contents arrive. Cleared on sign-out.
 */
object ListCache {
    private const val MAX_FOLDERS = 100
    private val folders = object : LinkedHashMap<Long, NodeListing>(32, 0.75f, true) {
        override fun removeEldestEntry(eldest: MutableMap.MutableEntry<Long, NodeListing>?) = size > MAX_FOLDERS
    }
    private val nodes = HashMap<Long, FileNode>()
    private val lists = HashMap<String, List<FileNode>>()

    @Synchronized fun folder(id: Long): NodeListing? = folders[id]

    @Synchronized fun putFolder(listing: NodeListing) {
        folders[listing.node.id] = listing
        nodes[listing.node.id] = listing.node
        listing.children?.forEach { nodes[it.id] = it }
        if (nodes.size > 5_000) nodes.clear()
    }

    @Synchronized fun node(id: Long): FileNode? = nodes[id]

    @Synchronized fun list(key: String): List<FileNode>? = lists[key]
    @Synchronized fun putList(key: String, items: List<FileNode>) { lists[key] = items; items.forEach { nodes[it.id] = it } }

    /** A file or folder was deleted in the app: it leaves every listing kept here. */
    @Synchronized fun forget(id: Long) {
        nodes.remove(id)
        folders.remove(id)
        for ((key, l) in folders.entries.toList()) if (l.children?.any { it.id == id } == true) folders[key] = l.copy(children = l.children?.filter { it.id != id })
        for ((key, l) in lists.entries.toList()) if (l.any { it.id == id }) lists[key] = l.filter { it.id != id }
    }

    /**
     * Counts the stars set or removed in the app. The server sends no live update for a star, so the Favorites list
     * reads itself again when this changes (also when the request ended after a rotation, in a screen that did not start it).
     */
    val stars = kotlinx.coroutines.flow.MutableStateFlow(0)

    /** A star was set or removed in the app. A file that lost its star leaves the Favorites list kept here. */
    @Synchronized fun starred(id: Long, on: Boolean) {
        if (!on) lists["favorites"]?.let { l -> if (l.any { it.id == id }) lists["favorites"] = l.filter { it.id != id } }
        stars.value++
    }

    @Synchronized fun clear() { folders.clear(); nodes.clear(); lists.clear() }
}
