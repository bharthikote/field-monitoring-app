package com.fieldmonitoring.app.ui.screens

import androidx.compose.foundation.background
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.collectAsState
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Modifier
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import com.fieldmonitoring.app.data.AttentionRecord
import com.fieldmonitoring.app.ui.AppViewModel
import com.fieldmonitoring.app.ui.Format
import com.fieldmonitoring.app.ui.components.ConfirmDialog
import com.fieldmonitoring.app.ui.components.DangerChip
import com.fieldmonitoring.app.ui.components.EmptyState
import com.fieldmonitoring.app.ui.components.FsCard
import com.fieldmonitoring.app.ui.components.SectionTitle
import com.fieldmonitoring.app.ui.components.TonalChip
import com.fieldmonitoring.app.ui.theme.Fs
import com.fieldmonitoring.app.ui.theme.FsText

/**
 * Every record the server refused, with its reason. Needed because the thing
 * a record belongs to (an issue, a demo) may no longer be in the user's lists.
 */
@Composable
fun AttentionScreen(vm: AppViewModel) {
    val status by vm.status.collectAsState()
    val records = remember(vm.dataVersion, status.attention) { vm.repo.attentionRecords() }
    var discarding by remember { mutableStateOf<AttentionRecord?>(null) }

    Column(
        Modifier.fillMaxSize().background(Fs.Background).verticalScroll(rememberScrollState()).padding(16.dp),
        verticalArrangement = Arrangement.spacedBy(12.dp),
    ) {
        SectionTitle("Needs attention")
        if (records.isEmpty()) EmptyState("Nothing needs your attention.")
        records.forEach { record ->
            FsCard {
                Text(record.title, color = Fs.Primary, fontWeight = FontWeight.Bold, fontSize = 17.sp)
                if (record.detail.isNotBlank()) Text(record.detail, color = Fs.OnSurface, fontSize = 15.sp)
                Text("Saved ${Format.dateTime(record.createdAt.toString())}", style = FsText.Label)
                Text(record.error, color = Fs.Danger, fontSize = 15.sp, modifier = Modifier.padding(top = 8.dp))
                Row(horizontalArrangement = Arrangement.spacedBy(10.dp), modifier = Modifier.padding(top = 12.dp)) {
                    TonalChip("Try again") { vm.retryRecord(record.id) }
                    DangerChip("Discard") { discarding = record }
                }
            }
        }
    }

    discarding?.let { record ->
        ConfirmDialog(
            title = "Discard this record?",
            message = "It will be deleted from this phone and never sent.",
            confirmText = "Discard",
            destructive = true,
            onDismiss = { discarding = null },
            onConfirm = {
                discarding = null
                vm.discardRecord(record.id)
            },
        )
    }
}
