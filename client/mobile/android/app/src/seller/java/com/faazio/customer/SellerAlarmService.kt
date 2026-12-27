package com.faazio.customer

import android.app.Notification
import android.app.NotificationChannel
import android.app.NotificationManager
import android.app.PendingIntent
import android.app.Service
import android.content.Context
import android.content.Intent
import android.content.pm.ServiceInfo
import android.media.AudioManager
import android.media.ToneGenerator
import android.os.Build
import android.os.Handler
import android.os.IBinder
import android.os.Looper
import android.os.PowerManager

/**
 * Seller-only foreground service that loops a loud alarm tone on the ALARM usage stream for a
 * bounded burst (30-45 s), independent of WebView JS timers. Started from the high-priority FCM
 * data handler or the SellerAlert JS module; stopped on accept/reject/remote-handled/expiry.
 * Declared only in the seller flavor manifest.
 */
class SellerAlarmService : Service() {

  private val handler = Handler(Looper.getMainLooper())
  private var tone: ToneGenerator? = null
  private var wakeLock: PowerManager.WakeLock? = null
  private var running = false
  private var currentOrderId: String? = null

  private val toneTick = object : Runnable {
    override fun run() {
      if (!running) return
      try {
        tone?.startTone(ToneGenerator.TONE_SUP_RINGTONE, TONE_ON_MS)
      } catch (_: Exception) {
        // ToneGenerator can throw when the alarm stream is blocked by policy; keep the burst alive.
      }
      handler.postDelayed(this, (TONE_ON_MS + TONE_GAP_MS).toLong())
    }
  }

  private val burstEnd = Runnable { stopSelf() }

  override fun onBind(intent: Intent?): IBinder? = null

  override fun onStartCommand(intent: Intent?, flags: Int, startId: Int): Int {
    val action = intent?.action
    if (intent == null || action == ACTION_STOP) {
      stopSelf()
      return START_NOT_STICKY
    }
    val orderId = intent.getStringExtra(EXTRA_ORDER_ID) ?: ""
    val requested = intent.getLongExtra(EXTRA_BURST_MS, DEFAULT_BURST_MS)
    val burstMs = requested.coerceIn(MIN_BURST_MS, MAX_BURST_MS)

    // Deduplicate by order_id: a repeated push for the same order never restarts the timer or
    // layers a second tone stream.
    if (running && currentOrderId == orderId) return START_NOT_STICKY

    createChannel()
    try {
      val notification = buildNotification(orderId)
      if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q) {
        startForeground(NOTIFICATION_ID, notification, ServiceInfo.FOREGROUND_SERVICE_TYPE_MEDIA_PLAYBACK)
      } else {
        startForeground(NOTIFICATION_ID, notification)
      }
    } catch (_: Exception) {
      // Foreground start denied (e.g. background restriction): fall through to a best-effort tone.
    }

    running = true
    currentOrderId = orderId
    activeOrderId = orderId
    activeUntilMs = System.currentTimeMillis() + burstMs

    try {
      val audio = getSystemService(AudioManager::class.java)
      val alarmMax = audio?.getStreamMaxVolume(AudioManager.STREAM_ALARM) ?: 7
      tone = ToneGenerator(AudioManager.STREAM_ALARM, (alarmMax * 100 / 7).coerceIn(1, 100))
    } catch (_: Exception) {
      tone = null
    }

    try {
      val power = getSystemService(PowerManager::class.java)
      wakeLock = power?.newWakeLock(PowerManager.PARTIAL_WAKE_LOCK, "faazio:seller-alarm")?.apply {
        setReferenceCounted(false)
        // Guaranteed timeout so a crash can never hold the CPU awake forever.
        acquire(burstMs + 5_000L)
      }
    } catch (_: Exception) {
      wakeLock = null
    }

    handler.removeCallbacks(toneTick)
    handler.removeCallbacks(burstEnd)
    handler.post(toneTick)
    handler.postDelayed(burstEnd, burstMs)
    return START_NOT_STICKY
  }

  override fun onDestroy() {
    running = false
    handler.removeCallbacksAndMessages(null)
    try {
      tone?.stopTone()
      tone?.release()
    } catch (_: Exception) {
      // no-op
    }
    tone = null
    try {
      if (wakeLock?.isHeld == true) wakeLock?.release()
    } catch (_: Exception) {
      // no-op
    }
    wakeLock = null
    if (activeOrderId == currentOrderId) {
      activeOrderId = null
      activeUntilMs = 0L
    }
    try {
      stopForeground(STOP_FOREGROUND_REMOVE)
    } catch (_: Exception) {
      // no-op
    }
    super.onDestroy()
  }

  private fun createChannel() {
    val manager = getSystemService(NotificationManager::class.java) ?: return
    val channel = NotificationChannel(
      CHANNEL_ID,
      "Order alarm",
      NotificationManager.IMPORTANCE_HIGH,
    ).apply {
      description = "Ringing alarm for new orders awaiting accept or reject"
      setSound(null, null)
      enableVibration(true)
    }
    manager.createNotificationChannel(channel)
  }

  private fun buildNotification(orderId: String): Notification {
    val launch = Intent(this, MainActivity::class.java).apply {
      flags = Intent.FLAG_ACTIVITY_SINGLE_TOP or Intent.FLAG_ACTIVITY_CLEAR_TOP
    }
    val pending = PendingIntent.getActivity(
      this,
      0,
      launch,
      PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE,
    )
    val builder = Notification.Builder(this, CHANNEL_ID)
      .setSmallIcon(android.R.drawable.ic_lock_idle_alarm)
      .setContentTitle("New order waiting")
      .setContentText(if (orderId.isEmpty()) "Tap to accept or reject" else "Order $orderId — tap to accept")
      .setCategory(Notification.CATEGORY_ALARM)
      .setOngoing(true)
      .setAutoCancel(false)
      .setContentIntent(pending)
    try {
      builder.setFullScreenIntent(pending, true)
    } catch (_: Exception) {
      // Full-screen intent unavailable: the heads-up + ringing alarm remain the fallback.
    }
    return builder.build()
  }

  companion object {
    const val ACTION_START = "com.faazio.seller.ALARM_START"
    const val ACTION_STOP = "com.faazio.seller.ALARM_STOP"
    const val EXTRA_ORDER_ID = "order_id"
    const val EXTRA_BURST_MS = "burst_ms"
    const val CHANNEL_ID = "seller_alarm"
    const val NOTIFICATION_ID = 7401
    const val DEFAULT_BURST_MS = 45_000L
    const val MIN_BURST_MS = 30_000L
    const val MAX_BURST_MS = 45_000L
    private const val TONE_ON_MS = 900
    private const val TONE_GAP_MS = 250

    @Volatile var activeOrderId: String? = null
      private set
    @Volatile var activeUntilMs: Long = 0L
      private set

    /** Start (or keep running) the alarm for one order. Deduplicated by order_id. */
    fun start(context: Context, orderId: String, burstMs: Long = DEFAULT_BURST_MS) {
      if (activeOrderId == orderId && activeUntilMs > System.currentTimeMillis()) return
      val intent = Intent(context, SellerAlarmService::class.java).apply {
        action = ACTION_START
        putExtra(EXTRA_ORDER_ID, orderId)
        putExtra(EXTRA_BURST_MS, burstMs)
      }
      try {
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
          context.startForegroundService(intent)
        } else {
          context.startService(intent)
        }
      } catch (_: Exception) {
        // Background start refused: the heads-up notification still informs the seller.
      }
    }

    /**
     * Stop the alarm. With an orderId only that order's alarm is stopped so accepting order #1
     * never silences a pending order #2; null stops whatever is ringing.
     */
    fun stop(context: Context, orderId: String? = null) {
      val current = activeOrderId
      if (orderId != null && current != null && current != orderId) return
      context.stopService(Intent(context, SellerAlarmService::class.java))
    }
  }
}
