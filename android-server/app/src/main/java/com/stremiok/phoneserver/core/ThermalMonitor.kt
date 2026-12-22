package com.stremiok.phoneserver.core

import android.content.BroadcastReceiver
import android.content.Context
import android.content.Intent
import android.content.IntentFilter
import android.os.BatteryManager
import android.os.Build
import android.os.PowerManager
import java.util.concurrent.CopyOnWriteArrayList

data class ThermalSnapshot(
    val tempC: Float,
    val isCharging: Boolean,
    val androidThermalStatus: Int,
    val effectiveProfile: ThermalProfile,
    val coolingActive: Boolean,
    val overheatWarning: Boolean,
    val badgeTr: String
)

class ThermalMonitor(
    private val context: Context,
    private var baseProfile: ThermalProfile,
    private var autoCool: Boolean
) {
    private val listeners = CopyOnWriteArrayList<(ThermalSnapshot) -> Unit>()
    private val powerManager = context.getSystemService(Context.POWER_SERVICE) as? PowerManager
    private var registered = false

    @Volatile private var tempC: Float = 0f
    @Volatile private var isCharging: Boolean = false
    @Volatile private var coolingActive: Boolean = false
    @Volatile private var effectiveProfile: ThermalProfile = baseProfile

    private val receiver = object : BroadcastReceiver() {
        override fun onReceive(ctx: Context?, intent: Intent?) {
            if (intent == null) return
            val rawTemp = intent.getIntExtra(BatteryManager.EXTRA_TEMPERATURE, 0)
            if (rawTemp > 0) tempC = rawTemp / 10.0f
            val status = intent.getIntExtra(BatteryManager.EXTRA_STATUS, -1)
            isCharging = status == BatteryManager.BATTERY_STATUS_CHARGING ||
                status == BatteryManager.BATTERY_STATUS_FULL
            recomputeAndNotify()
        }
    }

    fun start() {
        if (registered) return
        val filter = IntentFilter(Intent.ACTION_BATTERY_CHANGED)
        val sticky = if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU) {
            context.registerReceiver(receiver, filter, Context.RECEIVER_NOT_EXPORTED)
        } else {
            context.registerReceiver(receiver, filter)
        }
        sticky?.let { receiver.onReceive(context, it) }
        registered = true
    }

    fun stop() {
        if (!registered) return
        try {
            context.unregisterReceiver(receiver)
        } catch (_: Exception) {
        }
        registered = false
    }

    fun updateSettings(profile: ThermalProfile, autoCoolEnabled: Boolean) {
        baseProfile = profile
        autoCool = autoCoolEnabled
        recomputeAndNotify()
    }

    fun addListener(listener: (ThermalSnapshot) -> Unit) {
        listeners.add(listener)
    }

    fun removeListener(listener: (ThermalSnapshot) -> Unit) {
        listeners.remove(listener)
    }

    fun snapshot(): ThermalSnapshot {
        val osStatus = getAndroidThermalStatus()
        val eff = NetUtils.selectEffectiveProfile(baseProfile, autoCool, tempC, osStatus, coolingActive)
        val cooling = autoCool && (eff == ThermalProfile.COOLDOWN || (eff == ThermalProfile.ECO && baseProfile != ThermalProfile.ECO))
        val overheat = tempC >= 41.5f || osStatus >= 3
        val badge = when {
            overheat -> "Çok Sıcak — Düşük Kalite"
            tempC >= 39.0f || osStatus == 2 -> "Ilık — Optimize Ediliyor"
            tempC > 0f -> "Serin"
            else -> "Otomatik"
        }
        return ThermalSnapshot(tempC, isCharging, osStatus, eff, cooling, overheat, badge)
    }

    private fun getAndroidThermalStatus(): Int {
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q) {
            return try {
                powerManager?.currentThermalStatus ?: 0
            } catch (_: Exception) {
                0
            }
        }
        return 0
    }

    private fun recomputeAndNotify() {
        val snap = snapshot()
        effectiveProfile = snap.effectiveProfile
        coolingActive = snap.coolingActive
        for (l in listeners) {
            try {
                l(snap)
            } catch (_: Exception) {
            }
        }
    }
}
