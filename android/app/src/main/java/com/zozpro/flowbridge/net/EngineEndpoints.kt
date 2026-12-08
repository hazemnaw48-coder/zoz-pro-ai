package com.zozpro.flowbridge.net

/**
 * Base URL of the device-agent action API.
 *
 * The side build talks to the standalone Cloudflare Worker (Worker + D1), which serves the same
 * action contract as the old Supabase function at /functions/v1/zoz-pro-device-agent: the request
 * body carries `action` plus its fields, the device credential travels in `x-zoz-device-token`, and
 * the response is `{ ok: true, ... }` or `{ ok: false, error }`.
 *
 * Nothing in this constant points at the Supabase project. The unit test next to it asserts that,
 * so a future edit cannot quietly send the control plane back to Supabase.
 */
object EngineEndpoints {
    const val CONTROL_HOST = "zoz-appcontrol-auto2.elzozhazem379.workers.dev"
    const val CONTROL_PATH = "/functions/v1/zoz-pro-device-agent"
    const val CONTROL_API = "https://$CONTROL_HOST$CONTROL_PATH"
}
