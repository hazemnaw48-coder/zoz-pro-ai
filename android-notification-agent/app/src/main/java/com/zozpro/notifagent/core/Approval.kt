package com.zozpro.notifagent.core

/** Actions that would leave the app. V1 implements none of them. */
enum class ExternalAction { SEND_REPLY, CREATE_REMOTE_TASK, UPLOAD_CONTEXT }

sealed class ActionResult {
    object DeniedNotApproved : ActionResult()
    data class BlockedInV1(val reason: String) : ActionResult()
}

/**
 * Owner approval gate. Approval is a local decision on a draft. Even an approved draft cannot trigger an external
 * action in V1: the owner copies the reply text and sends it from the official WhatsApp app by hand.
 */
object ApprovalGate {
    fun approve(e: LogEntry, nowMs: Long) = e.copy(status = Status.APPROVED, updatedMs = nowMs)
    fun reject(e: LogEntry, nowMs: Long) = e.copy(status = Status.REJECTED, updatedMs = nowMs)

    fun execute(e: LogEntry, action: ExternalAction): ActionResult {
        if (e.status != Status.APPROVED) return ActionResult.DeniedNotApproved
        return ActionResult.BlockedInV1("V1 has no network and no sending path: $action stays a draft.")
    }

    /** The only output the owner can take out of V1: reply text to paste by hand. Requires approval. */
    fun copyableReply(e: LogEntry): String? = if (e.status == Status.APPROVED) e.replyDraft else null
}
