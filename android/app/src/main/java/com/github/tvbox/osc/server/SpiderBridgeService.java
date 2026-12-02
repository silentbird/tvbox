package com.github.tvbox.osc.server;

import android.app.Notification;
import android.app.NotificationChannel;
import android.app.NotificationManager;
import android.app.Service;
import android.content.Intent;
import android.os.Build;
import android.os.IBinder;

import androidx.annotation.Nullable;

import com.github.tvbox.osc.R;
import com.github.tvbox.osc.api.ApiConfig;

/**
 * 极简无界面前台服务：在无头 Android 模拟器或局域网安卓设备上直接拉起 RemoteServer（含 /bridge/* 接口），
 * 无需打开任何 Activity UI。
 */
public class SpiderBridgeService extends Service {

    private static final String CHANNEL_ID = "tvbox_spider_bridge";
    private static final int NOTIFICATION_ID = 9978;

    @Override
    public void onCreate() {
        super.onCreate();
        startForegroundCompat();
        ApiConfig.get();
        ControlManager.get().startServer();
    }

    @Override
    public int onStartCommand(Intent intent, int flags, int startId) {
        startForegroundCompat();
        ControlManager.get().startServer();
        return START_STICKY;
    }

    private void startForegroundCompat() {
        try {
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
                NotificationManager nm = (NotificationManager) getSystemService(NOTIFICATION_SERVICE);
                if (nm != null && nm.getNotificationChannel(CHANNEL_ID) == null) {
                    NotificationChannel ch = new NotificationChannel(
                            CHANNEL_ID,
                            "TVBox Spider Bridge",
                            NotificationManager.IMPORTANCE_LOW
                    );
                    nm.createNotificationChannel(ch);
                }
                Notification notification = new Notification.Builder(this, CHANNEL_ID)
                        .setContentTitle("TVBox Spider Bridge")
                        .setContentText("JAR Bridge HTTP running on :" + RemoteServer.serverPort)
                        .setSmallIcon(R.drawable.app_icon)
                        .build();
                startForeground(NOTIFICATION_ID, notification);
            } else {
                Notification notification = new Notification.Builder(this)
                        .setContentTitle("TVBox Spider Bridge")
                        .setContentText("JAR Bridge HTTP running on :" + RemoteServer.serverPort)
                        .setSmallIcon(R.drawable.app_icon)
                        .build();
                startForeground(NOTIFICATION_ID, notification);
            }
        } catch (Throwable ignored) {
        }
    }

    @Nullable
    @Override
    public IBinder onBind(Intent intent) {
        return null;
    }
}
