package com.zozpro.nabdhub

import com.zozpro.nabdhub.core.AppPolicy
import com.zozpro.nabdhub.core.SettingsStore

class MemSettings : SettingsStore {
    override var captureEnabled = false
    override var endpoint = ""
    override var deviceId = "dev-test"
    private val pol = mutableMapOf<String, AppPolicy>()
    private var sec: ByteArray? = null
    private val seenMap = mutableMapOf<String, String>()
    override fun policy(pkg: String) = pol[pkg]
    override fun setPolicy(pkg: String, policy: AppPolicy) { pol[pkg] = policy }
    override fun secret() = sec
    override fun setSecret(value: ByteArray?) { sec = value }
    override fun noteSeen(pkg: String, label: String) { seenMap[pkg] = label }
    override fun seen(): Map<String, String> = seenMap
}
