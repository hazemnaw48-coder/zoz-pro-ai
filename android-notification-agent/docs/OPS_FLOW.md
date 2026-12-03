# Operational flow proof (OPS_FLOW)

What `OperationalFlowTest` proves end to end on synthetic data, in CI, with each stage printed as a `FLOW|stage|PASS|detail` line in the run log:

1. Capture: a raw WhatsApp notification becomes a stored entry.
2. Grouping: a second message in the same chat inside the 60s window merges into the same draft.
3. Classification: category + language, and an Arabic summary from the merged messages.
4. Auto path OFF: `AutoReplyPipeline` attempts nothing and logs nothing while `autoEnabled=false`.
5. Manual reply without owner approval: `BLOCKED_NOT_APPROVED`, logged without text.
6. Owner approval, then send through `ReplyGate` only: `SENT` via the injected sender; attempt logged without the reply text.
7. Groups: stored for review, reply always `BLOCKED_GROUP`.
8. Sensitive content (OTP): refused by `SafetyPolicy` (`BLOCKED_SENSITIVE`) even with auto ON and the chat allowlisted.
9. STOP NOW (capture+reply+auto off, same as `Runtime.setCapture(false)`): new capture skipped (`CAPTURE_OFF`), gate refuses (`BLOCKED_REPLY_OFF`), nothing sent.
10. Analytics computed from the run's real local data (counts, blocked, sent, failures).
11. Health snapshot (`core/Health.kt`) reflects the stopped state and the clean failure record.
12. Agent contract: only minimised derived fields leave an entry; `MockAgentCoreAdapter` uses no network; approval still required.

Evidence labels used in reports:
- VERIFIED: proven by a passing CI test named here.
- REPORTED: read from code or a config file, not executed.
- NOT TESTED: needs a device, a live service, or owner action.

NOT TESTED anywhere in this proof: real notifications on a device, the real RemoteInput send action, RTL appearance on a device, any live link to the factory project or ZOZ agents, any network call. The app still has no INTERNET permission.
