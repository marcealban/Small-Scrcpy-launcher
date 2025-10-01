package com.iconextractor;

import android.Manifest;
import android.content.ActivityNotFoundException;
import android.content.Intent;
import android.content.pm.PackageManager;
import android.net.Uri;
import android.os.Build;
import android.os.Bundle;
import android.provider.Settings;
import android.widget.Button;
import android.widget.TextView;

import androidx.annotation.NonNull;
import androidx.appcompat.app.AppCompatActivity;
import androidx.core.app.ActivityCompat;
import androidx.core.content.ContextCompat;

/**
 * MainActivity provides a minimal interface to inform the user about the
 * permission requirements of the icon extraction process. The activity is not
 * intended to run the extraction itself – that is delegated to a foreground
 * service that must be started manually via ADB as requested. The UI only
 * guides the user through granting the necessary permissions.
 */
public class MainActivity extends AppCompatActivity {

    private static final int REQUEST_PERMISSIONS_CODE = 1001;

    private TextView statusTextView;
    private Button permissionsButton;

    @Override
    protected void onCreate(Bundle savedInstanceState) {
        super.onCreate(savedInstanceState);
        setContentView(R.layout.activity_main);

        statusTextView = findViewById(R.id.statusTextView);
        permissionsButton = findViewById(R.id.permissionsButton);

        permissionsButton.setOnClickListener(view -> openAppSettings());

        requestNecessaryPermissions();
        updateUiState();
    }

    @Override
    protected void onResume() {
        super.onResume();
        updateUiState();
    }

    private void requestNecessaryPermissions() {
        if (!hasAllRequiredPermissions()) {
            if (Build.VERSION.SDK_INT < Build.VERSION_CODES.TIRAMISU) {
                ActivityCompat.requestPermissions(
                        this,
                        new String[]{
                                Manifest.permission.QUERY_ALL_PACKAGES,
                                Manifest.permission.READ_EXTERNAL_STORAGE,
                                Manifest.permission.WRITE_EXTERNAL_STORAGE
                        },
                        REQUEST_PERMISSIONS_CODE
                );
            } else {
                ActivityCompat.requestPermissions(
                        this,
                        new String[]{
                                Manifest.permission.QUERY_ALL_PACKAGES,
                                Manifest.permission.READ_EXTERNAL_STORAGE
                        },
                        REQUEST_PERMISSIONS_CODE
                );
            }
        }
    }

    private boolean hasAllRequiredPermissions() {
        boolean hasReadPermission;
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU) {
            // Android 13+ replaces the legacy external storage permissions with the
            // new media-specific permissions. The legacy READ permission is treated
            // as granted to avoid blocking the workflow on newer devices.
            hasReadPermission = true;
        } else {
            hasReadPermission = ContextCompat.checkSelfPermission(
                    this,
                    Manifest.permission.READ_EXTERNAL_STORAGE
            ) == PackageManager.PERMISSION_GRANTED;
        }

        boolean hasWritePermission = true;
        if (Build.VERSION.SDK_INT < Build.VERSION_CODES.TIRAMISU) {
            hasWritePermission = ContextCompat.checkSelfPermission(
                    this,
                    Manifest.permission.WRITE_EXTERNAL_STORAGE
            ) == PackageManager.PERMISSION_GRANTED;
        }

        boolean hasQueryPermission = ContextCompat.checkSelfPermission(
                this,
                Manifest.permission.QUERY_ALL_PACKAGES
        ) == PackageManager.PERMISSION_GRANTED;

        // QUERY_ALL_PACKAGES is a normal permission declared in the manifest,
        // therefore it is always granted at install time and does not require
        // runtime handling.
        return hasReadPermission && hasWritePermission && hasQueryPermission;
    }

    private void updateUiState() {
        if (hasAllRequiredPermissions()) {
            statusTextView.setText(R.string.permissions_ready_message);
            permissionsButton.setEnabled(false);
        } else {
            statusTextView.setText(R.string.permissions_required_message);
            permissionsButton.setEnabled(true);
        }
    }

    private void openAppSettings() {
        try {
            Intent intent = new Intent(Settings.ACTION_APPLICATION_DETAILS_SETTINGS);
            intent.setData(Uri.fromParts("package", getPackageName(), null));
            intent.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK);
            startActivity(intent);
        } catch (ActivityNotFoundException ignored) {
            Intent intent = new Intent(Settings.ACTION_MANAGE_APPLICATIONS_SETTINGS);
            intent.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK);
            startActivity(intent);
        }
    }

    @Override
    public void onRequestPermissionsResult(int requestCode,
                                           @NonNull String[] permissions,
                                           @NonNull int[] grantResults) {
        super.onRequestPermissionsResult(requestCode, permissions, grantResults);
        if (requestCode == REQUEST_PERMISSIONS_CODE) {
            updateUiState();
        }
    }
}
