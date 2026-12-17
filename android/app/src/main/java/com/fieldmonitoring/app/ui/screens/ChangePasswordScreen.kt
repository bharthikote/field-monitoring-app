package com.fieldmonitoring.app.ui.screens

import androidx.compose.foundation.background
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.imePadding
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.statusBarsPadding
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import com.fieldmonitoring.app.ui.AppViewModel
import com.fieldmonitoring.app.ui.components.ErrorText
import com.fieldmonitoring.app.ui.components.FieldSightLogo
import com.fieldmonitoring.app.ui.components.FsCard
import com.fieldmonitoring.app.ui.components.FsTextField
import com.fieldmonitoring.app.ui.components.PrimaryButton
import com.fieldmonitoring.app.ui.components.TonalButton
import com.fieldmonitoring.app.ui.theme.Fs
import com.fieldmonitoring.app.ui.theme.FsText

/**
 * First login of an account created from the KT App: the user replaces the
 * temporary password they were given with their own before using FieldSight.
 */
@Composable
fun ChangePasswordScreen(vm: AppViewModel) {
    var current by rememberSaveable { mutableStateOf("") }
    var new by rememberSaveable { mutableStateOf("") }
    var confirm by rememberSaveable { mutableStateOf("") }

    Column(
        Modifier.fillMaxSize().background(Fs.Background).statusBarsPadding().imePadding()
            .verticalScroll(rememberScrollState()).padding(horizontal = 16.dp, vertical = 32.dp),
        horizontalAlignment = Alignment.CenterHorizontally,
    ) {
        FieldSightLogo(markSize = 40.dp, textSize = 26.sp)
        Spacer(Modifier.height(24.dp))
        FsCard {
            Column(verticalArrangement = Arrangement.spacedBy(16.dp)) {
                Text("Set your password", style = androidx.compose.material3.MaterialTheme.typography.headlineSmall)
                Text(
                    "Welcome${vm.user?.name?.let { ", $it" } ?: ""}. Your account was created from the KT App with a temporary password. Choose your own to continue.",
                    style = FsText.Label,
                )
                if (!vm.knowsTemporaryPassword) {
                    FsTextField("Temporary password", current, { current = it }, required = true, password = true)
                }
                FsTextField("New password", new, { new = it }, required = true, password = true, placeholder = "At least 8 characters")
                FsTextField("Confirm new password", confirm, { confirm = it }, required = true, password = true)
                vm.passwordError?.let { ErrorText(it) }
                PrimaryButton(
                    if (vm.passwordBusy) "Saving..." else "Save and continue",
                    { vm.changePassword(current, new, confirm) },
                    Modifier.fillMaxWidth(),
                    enabled = !vm.passwordBusy,
                )
                TonalButton("Log out", { vm.logout(force = true) }, Modifier.fillMaxWidth())
            }
        }
    }
}
