package com.zozpro.flowbridge.notif

import com.zozpro.flowbridge.notif.core.NotifSettings

class MemSettings : NotifSettings {
    override var captureEnabled = false
    override var retentionHours = 24
    override var forwardEnabled = false
    override var forwardTextMode = false
    override var forwardKillSwitch = false
    override var forwardLastResult = ""
    private val sel = mutableSetOf<String>()
    private val seenMap = mutableMapOf<String, String>()
    override fun isSelected(pkg: String) = pkg in sel
    override fun setSelected(pkg: String, selected: Boolean) { if (selected) sel.add(pkg) else sel.remove(pkg) }
    override fun noteSeen(pkg: String, label: String) { seenMap[pkg] = label }
    override fun seen(): Map<String, String> = seenMap
    override fun clearSeen() = seenMap.clear()
}
