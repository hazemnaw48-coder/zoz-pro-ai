package com.zozpro.notifagent.core

/**
 * Local contract for a later link to ZOZ Intelligence / Agent Core (see docs/AGENT_CORE_CONTRACT.md).
 * V1 ships ONLY [MockAgentCoreAdapter]. The app has no INTERNET permission, so no real adapter can run.
 *
 * Data minimisation: the request never carries raw message text, only the already-derived fields below.
 */
data class AgentCoreRequest(
    val schema: String = "zoz.agent-core.request.v0",
    val deviceId: String,
    val entryId: String,
    val app: String,
    val isGroup: Boolean,
    val category: String,
    val priority: String,
    val lang: String,
    val messageCount: Int,
    val hasMedia: Boolean,
    val ownerApprovedUpload: Boolean
)

data class AgentCoreResponse(
    val schema: String = "zoz.agent-core.response.v0",
    val entryId: String,
    val suggestedCategory: String,
    val suggestedPriority: String,
    val requiresOwnerApproval: Boolean = true,
    val networkUsed: Boolean
)

interface AgentCoreAdapter {
    val name: String
    val usesNetwork: Boolean
    fun classify(req: AgentCoreRequest): AgentCoreResponse
}

/** Echoes the local classification. Never touches the network. Used in tests and as the documented placeholder. */
class MockAgentCoreAdapter : AgentCoreAdapter {
    override val name = "mock-local"
    override val usesNetwork = false
    var calls = 0
        private set

    override fun classify(req: AgentCoreRequest): AgentCoreResponse {
        calls++
        return AgentCoreResponse(entryId = req.entryId, suggestedCategory = req.category, suggestedPriority = req.priority, networkUsed = false)
    }
}

object AgentCoreBridge {
    /** Builds the minimised request. Returns null unless the owner enabled upload for this entry (always false in V1). */
    fun buildRequest(deviceId: String, e: LogEntry, ownerApprovedUpload: Boolean): AgentCoreRequest = AgentCoreRequest(
        deviceId = deviceId, entryId = e.id, app = e.app.name, isGroup = e.isGroup, category = e.category.name,
        priority = e.priority.name, lang = e.lang.name, messageCount = e.messages.size,
        hasMedia = e.messages.any { it.isMedia }, ownerApprovedUpload = ownerApprovedUpload
    )
}
