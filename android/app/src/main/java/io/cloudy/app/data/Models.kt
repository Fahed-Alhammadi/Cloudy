package io.cloudy.app.data

import kotlinx.serialization.Serializable

@Serializable
data class User(
    val id: String,
    val displayName: String = "",
    val email: String = "",
    val isAdmin: Boolean = false,
    val quotaBytes: Long? = null,
    val used: Long = 0,
    val rootId: Long = 0,
    /** Days deleted files stay in the trash (`/api/me` only). */
    val trashDays: Int? = null,
    /** The server makes small previews of pictures and PDFs (`/api/nodes/{id}/thumb`, server 1.19+, `/api/me` only). */
    val thumbnails: Boolean = false,
    /** The profile picture's version (`GET /api/users/{id}/avatar?v=<it>`, server 1.20+), or null when there is none. */
    val avatar: String? = null,
    /** Many small files in one request (`POST /api/uploads/batch`, server 2.3+, `/api/me` only); null = one by one. */
    val uploadBatch: UploadBatch? = null,
    /** The administrator's rules for public links (server 2.6+, `/api/me` only); null = no rules (older servers). */
    val sharing: SharingRules? = null,
    /** "Remove from Recent" and "Clear Recent" (`DELETE /api/recent[/{id}]`, server 2.13+, `/api/me` only). */
    val recentRemove: Boolean = false,
)

/** Administration → Sharing: whether links work at all, may take uploads, and need a password or an end date. */
@Serializable
data class SharingRules(
    val publicLinks: Boolean = true,
    val uploadLinks: Boolean = true,
    val requirePassword: Boolean = false,
    /** Links must end within this many days; 0 = no limit. */
    val maxExpiryDays: Int = 0,
)

/** Limits of one `POST /api/uploads/batch`: at most [files] files with [bytes] bytes together. */
@Serializable
data class UploadBatch(val files: Int, val bytes: Long)

/** One file's outcome in a batch upload: the stored [node], or why it was refused ([status] + [error]). */
@Serializable
data class BatchResult(val node: FileNode? = null, val status: Int = 0, val error: String? = null)

@Serializable
data class BatchAnswer(val results: List<BatchResult>)

/** A device token (Settings → Devices on the web, Account → Devices here). */
@Serializable
data class AppPassword(
    val id: Long,
    val name: String,
    val createdAt: String = "",
    val lastUsedAt: String? = null,
    /** The token this phone is signed in with. */
    val current: Boolean = false,
)

@Serializable
data class TokenResponse(val token: String, val user: User)

/** `GET /api/auth/options` (no sign-in): [appPasskeys] = the server has the app passkey sign-in page (2.7+). */
@Serializable
data class AuthOptions(val passwordReset: Boolean = false, val appPasskeys: Boolean = false)

@Serializable
data class FileNode(
    val id: Long,
    val name: String,
    val isDir: Boolean,
    val size: Long = 0,
    val mime: String = "",
    val etag: String = "",
    val mtime: String = "",
    val owner: String = "",
    val parentId: Long? = null,
    val favorite: Boolean = false,
    val shared: Boolean = false,
    // Present on "shared with you" and search results.
    val canEdit: Boolean? = null,
    val ownerName: String? = null,
    /** The owner's profile picture version ("shared with you", server 1.20+). */
    val ownerAvatar: String? = null,
    val shareId: Long? = null,
    val shareType: String? = null,
    val path: String? = null,
    /** `/api/home`: the folders above it as the user sees them ("" = their own top), and a folder's item count. */
    val location: String? = null,
    val items: Int? = null,
    /** `/api/photos`: when the picture or video was taken (else the file's date), and a video's length in seconds. */
    val at: String? = null,
    val duration: Double? = null,
)

/** `GET /api/home` (server 2.6+): top folders, the files changed lately and the favorites. */
@Serializable
data class HomeData(
    val folders: List<FileNode> = emptyList(),
    val recent: List<FileNode> = emptyList(),
    val favorites: List<FileNode> = emptyList(),
)

/** One page of `GET /api/photos` (server 2.6+): newest first; [next] is the cursor of the following page, null at the end. */
@Serializable
data class PhotoPage(val items: List<FileNode> = emptyList(), val next: String? = null)

/** `GET /status`: the server answers and which version it runs. */
@Serializable
data class ServerStatus(val ok: Boolean = false, val version: String? = null)

@Serializable
data class Crumb(val id: Long, val name: String)

@Serializable
data class NodeListing(
    val node: FileNode,
    val perm: String,
    val breadcrumb: List<Crumb>,
    val children: List<FileNode>? = null,
)

@Serializable
data class TrashItem(
    val id: Long,
    val name: String,
    val isDir: Boolean,
    val size: Long = 0,
    val mime: String = "",
    val deletedAt: String = "",
    val originalPath: String? = null,
)

@Serializable
data class Share(
    val id: Long,
    val nodeId: Long,
    val type: String,
    val shareWith: String? = null,
    /** The person's display name and profile picture version (user shares, server 1.20+). */
    val shareWithName: String? = null,
    val shareWithAvatar: String? = null,
    val canEdit: Boolean = false,
    val token: String? = null,
    val url: String? = null,
    val hasPassword: Boolean = false,
    val expiresAt: String? = null,
    /** Who a link is for, as its owner wrote it (only they see it). */
    val label: String? = null,
    /** `/api/shares/outgoing`: the shared item, with `location` = the name of its folder ("" = the top). */
    val node: FileNode? = null,
)

@Serializable
data class UploadSession(val id: String, val chunkSize: Long, val received: Long = 0, val size: Long = 0)

/** `GET /api/uploads/{id}`: how far an upload session got (to resume it). */
@Serializable
data class UploadStatus(val received: Long, val size: Long)

@Serializable
data class UploadedNode(val id: Long, val name: String, val size: Long)

@Serializable
data class ChunkResult(val received: Long, val done: Boolean, val node: UploadedNode? = null)

@Serializable
data class Sharees(val users: List<Sharee> = emptyList(), val groups: List<ShareeGroup> = emptyList())

@Serializable
data class Sharee(val id: String, val displayName: String = "", val avatar: String? = null)

@Serializable
data class ShareeGroup(val id: String)

/** Live update from `GET /api/events`: folders whose listing changed; `shares` = shared-with-me changed. */
@Serializable
data class ChangeEvent(
    val folders: List<Long> = emptyList(),
    val shares: Boolean = false,
    /** Not sent by the server: set for its `recent` event (2.12+), when the person opened a file on one of their devices. */
    val recent: Boolean = false,
)

/** `GET /api/office`: extensions the server can show as PDF previews (`/api/nodes/{id}/preview`). */
@Serializable
data class OfficeInfo(val enabled: Boolean = false, val extensions: List<String> = emptyList())
