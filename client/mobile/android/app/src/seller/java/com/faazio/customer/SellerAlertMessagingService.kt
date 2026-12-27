package com.faazio.customer

import android.app.Notification
import android.app.NotificationChannel
import android.app.NotificationManager
import android.app.PendingIntent
import android.content.Intent
import com.google.firebase.messaging.FirebaseMessagingService
import com.google.firebase.messaging.RemoteMessage

/**
 * Seller-only FCM entry point. High-priority data messages start the alarm foreground service
 * immediately (inside the FCM callback, so the Android 12+ foreground-service start exemption
 * applies and the 5 s start window is met). SELLER_ORDER_HANDLED stops only that order's alarm.
 * Declared only in the seller flavor manifest, with a higher intent-filter priority than the RN
 * Firebase default service; events are still forwarded to the JS layer through SellerAlertModule.
 */
class SellerAlertMessagingService : FirebaseMessagingService() {

  override fun onMessageReceived(message: RemoteMessage) {
    val data = message.data
    val kind = data["kind"] ?: data["type"] ?: ""
    val orderId = data["order_id"] ?: data["orderId"] ?: ""
    val vertical = data["vertical"] ?: ""
    val expiresAt = data["expires_at"] ?: data["expiresAt"] ?: ""

    if (kind == "SELLER_ORDER_HANDLED") {
      SellerAlarmService.stop(this, orderId.ifEmpty { null })
      SellerAlertModule.emit("handled", orderId.ifEmpty { null }, kind, vertical, expiresAt)
      return
    }

    SellerAlertModule.emit("new_order", orderId.ifEmpty { null }, kind, vertical, expiresAt)

    val isOrder =
      kind == "SELLER_ORDER_NEW" ||
        data["order_id"] != null ||
        data["orderId"] != null
    if (isOrder) {
      val burst = (data["burst_ms"] ?: "").toLongOrNull() ?: SellerAlarmService.DEFAULT_BURST_MS
      SellerAlarmService.start(this, orderId, burst)
    }
    // Data-only payloads are the contract; if a legacy payload carries a notification block this
    // service owns delivery, so post a heads-up equivalent instead of silently dropping it.
    val notification = message.notification
    if (notification != null) {
      postHeadsUp(notification.title ?: "New order", notification.body ?: "")
    }
  }

  private fun postHeadsUp(title: String, body: String) {
    try {
      val manager = getSystemService(NotificationManager::class.java) ?: return
      val channel = NotificationChannel(
        "seller_orders",
        "New orders",
        NotificationManager.IMPORTANCE_HIGH,
      )
      manager.createNotificationChannel(channel)
      val pending = PendingIntent.getActivity(
        this,
        1,
        Intent(this, MainActivity::class.java).apply {
          flags = Intent.FLAG_ACTIVITY_SINGLE_TOP or Intent.FLAG_ACTIVITY_CLEAR_TOP
        },
        PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE,
      )
      val built = Notification.Builder(this, "seller_orders")
        .setSmallIcon(android.R.drawable.ic_dialog_info)
        .setContentTitle(title)
        .setContentText(body)
        .setCategory(Notification.CATEGORY_MESSAGE)
        .setAutoCancel(true)
        .setContentIntent(pending)
        .build()
      manager.notify(7402, built)
    } catch (_: Exception) {
      // Notification permission revoked: the alarm service still runs.
    }
  }
}
