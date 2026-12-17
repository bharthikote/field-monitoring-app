package com.fieldmonitoring.app.data

import android.Manifest
import android.app.NotificationChannel
import android.app.NotificationManager
import android.app.PendingIntent
import android.content.Context
import android.content.Intent
import android.content.pm.PackageManager
import android.os.Build
import androidx.core.app.NotificationCompat
import androidx.core.app.NotificationManagerCompat
import androidx.core.content.ContextCompat
import com.fieldmonitoring.app.MainActivity
import com.fieldmonitoring.app.R

/**
 * Shows FieldSight's notifications (e.g. "You've been assigned a new issue:
 * Wilting") as Android notifications. The sync worker fetches them whenever
 * it runs with a connection (at least every 15 minutes), so no Firebase or
 * Google Play push service is needed. Tapping one opens the Issues tab.
 */
object Notifier {
    private const val CHANNEL = "issues"
    const val EXTRA_OPEN = "open"
    const val OPEN_ISSUES = "issues"

    fun canNotify(context: Context): Boolean =
        Build.VERSION.SDK_INT < 33 ||
            ContextCompat.checkSelfPermission(context, Manifest.permission.POST_NOTIFICATIONS) == PackageManager.PERMISSION_GRANTED

    fun show(context: Context, items: List<AppNotification>) {
        if (items.isEmpty() || !canNotify(context)) return
        val manager = context.getSystemService(NotificationManager::class.java)
        manager.createNotificationChannel(
            NotificationChannel(CHANNEL, "Issues on your demos", NotificationManager.IMPORTANCE_HIGH).apply {
                description = "Problems raised on your demos, and issues waiting for you"
            },
        )
        val open = PendingIntent.getActivity(
            context, 0,
            Intent(context, MainActivity::class.java).putExtra(EXTRA_OPEN, OPEN_ISSUES)
                .addFlags(Intent.FLAG_ACTIVITY_NEW_TASK or Intent.FLAG_ACTIVITY_CLEAR_TOP),
            PendingIntent.FLAG_IMMUTABLE or PendingIntent.FLAG_UPDATE_CURRENT,
        )
        val nm = NotificationManagerCompat.from(context)
        items.take(5).forEach { n ->
            val notification = NotificationCompat.Builder(context, CHANNEL)
                .setSmallIcon(R.drawable.ic_launcher_foreground)
                .setColor(0xFF00664A.toInt())
                .setContentTitle("FieldSight")
                .setContentText(n.message)
                .setStyle(NotificationCompat.BigTextStyle().bigText(n.message))
                .setContentIntent(open)
                .setAutoCancel(true)
                .build()
            runCatching { nm.notify(n.id.hashCode(), notification) }
        }
        if (items.size > 5) {
            runCatching {
                nm.notify(
                    CHANNEL.hashCode(),
                    NotificationCompat.Builder(context, CHANNEL)
                        .setSmallIcon(R.drawable.ic_launcher_foreground)
                        .setContentTitle("FieldSight")
                        .setContentText("${items.size - 5} more updates on your issues")
                        .setContentIntent(open)
                        .setAutoCancel(true)
                        .build(),
                )
            }
        }
    }
}
