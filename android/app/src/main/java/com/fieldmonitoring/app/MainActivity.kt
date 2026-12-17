package com.fieldmonitoring.app

import android.content.Intent
import android.os.Bundle
import androidx.activity.ComponentActivity
import androidx.activity.compose.setContent
import androidx.activity.enableEdgeToEdge
import androidx.compose.runtime.mutableStateOf
import com.fieldmonitoring.app.data.Notifier
import com.fieldmonitoring.app.ui.FieldSightRoot
import com.fieldmonitoring.app.ui.theme.FieldSightTheme

class MainActivity : ComponentActivity() {
    /** Set when the app is opened from a notification ("issues"); Root acts on it once. */
    private val openRequest = mutableStateOf<String?>(null)

    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        enableEdgeToEdge()
        openRequest.value = intent?.getStringExtra(Notifier.EXTRA_OPEN)
        setContent {
            FieldSightTheme {
                FieldSightRoot(openRequest = openRequest.value, onOpenHandled = { openRequest.value = null })
            }
        }
    }

    override fun onNewIntent(intent: Intent) {
        super.onNewIntent(intent)
        openRequest.value = intent.getStringExtra(Notifier.EXTRA_OPEN)
    }
}
