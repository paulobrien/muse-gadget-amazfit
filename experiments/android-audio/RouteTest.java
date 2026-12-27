package com.paulobrien.muse.audiotest;

import android.Manifest;
import android.app.Activity;
import android.bluetooth.BluetoothAdapter;
import android.bluetooth.BluetoothDevice;
import android.bluetooth.BluetoothManager;
import android.bluetooth.BluetoothProfile;
import android.content.Intent;
import android.provider.Settings;
import android.content.pm.PackageManager;
import android.media.*;
import android.os.Bundle;
import android.os.SystemClock;
import android.view.*;
import android.widget.*;
import java.util.ArrayList;
import java.util.Arrays;
import java.util.List;

/** Foreground only. No files, network, account or automatic start. */
public final class RouteTest extends Activity {
    private AudioManager audio;
    private final List<AudioDeviceInfo> devices = new ArrayList<>();
    private TextView status, diagnostics;
    private BluetoothAdapter adapter;
    private BluetoothProfile hfpProxy;
    private boolean visible, binding;
    private Spinner picker;
    private Button start, refresh;
    private volatile boolean running;
    private boolean busy;
    private static final int RATE = 16000, BLOCK = 320;
    private static final String[] PERMS = {Manifest.permission.RECORD_AUDIO, Manifest.permission.BLUETOOTH_CONNECT};

    @Override public void onCreate(Bundle saved) {
        super.onCreate(saved);
        audio = getSystemService(AudioManager.class);
        BluetoothManager manager=getSystemService(BluetoothManager.class);
        adapter=manager==null?null:manager.getAdapter();
        ScrollView scroll = new ScrollView(this);
        LinearLayout layout = new LinearLayout(this);
        layout.setOrientation(LinearLayout.VERTICAL);
        int pad = (int)(24 * getResources().getDisplayMetrics().density);
        layout.setPadding(pad, 2*pad, pad, 2*pad);
        scroll.addView(layout);
        setContentView(scroll);
        label(layout,"Muse   /   Audio lab 0.2",28);
        label(layout,"Check the Active 3 Premium call connection. Refresh reads the local Bluetooth status. It does not record.",17);
        diagnostics=label(layout,"Allow nearby devices to inspect call routes.",16);
        diagnostics.setTextColor(0xff8edbd3);
        picker = new Spinner(this);
        layout.addView(picker);
        refresh = button(layout,"Find Bluetooth devices", v -> {
            if (permitted()) scan(); else requestPermissions(PERMS,1);
        });
        start = button(layout,"Test watch audio",v -> begin());
        start.setEnabled(false);
        button(layout,"Stop",v -> cancel());
        status = label(layout,"Allow nearby devices and microphone access to start. No phone call, network or saved recording.",18);
        button(layout,"Android Bluetooth settings",v -> {
            if(busy) return;
            try { startActivity(new Intent(Settings.ACTION_BLUETOOTH_SETTINGS)); }
            catch(RuntimeException e) { status.setText("Open Bluetooth settings on the phone."); }
        });
        label(layout,"Speak for three seconds when prompted. Listen for your voice on the watch. Check whether the Muse watch screen stays visible.",16);
    }
    private TextView label(LinearLayout layout,String s,int size) {
        TextView v=new TextView(this); v.setText(s); v.setTextSize(size);
        v.setPadding(0,16,0,28); layout.addView(v); return v;
    }
    private Button button(LinearLayout l,String s,View.OnClickListener listener) {
        Button b=new Button(this); b.setText(s); b.setAllCaps(false);
        b.setOnClickListener(listener); l.addView(b); return b;
    }
    private boolean permitted() {
        for(String p:PERMS) if(checkSelfPermission(p)!=PackageManager.PERMISSION_GRANTED) return false;
        return true;
    }
    @Override public void onRequestPermissionsResult(int code,String[] names,int[] results) {
        super.onRequestPermissionsResult(code,names,results);
        if(permitted()) scan();
        else status.setText("Grant both permissions to run the test.");
    }
    private static boolean headset(AudioDeviceInfo d) {
        return d!=null && (d.getType()==AudioDeviceInfo.TYPE_BLUETOOTH_SCO ||
            d.getType()==AudioDeviceInfo.TYPE_BLE_HEADSET);
    }
    private boolean activeWatch(BluetoothDevice device) {
        String name=device.getName();
        if(name==null) return false;
        String normal=name.toLowerCase(java.util.Locale.ROOT).replaceAll("[^a-z0-9]","");
        return normal.contains("active3");
    }
    private static String profileState(int state) {
        switch(state) {
            case BluetoothProfile.STATE_CONNECTED: return "connected";
            case BluetoothProfile.STATE_CONNECTING: return "connecting";
            case BluetoothProfile.STATE_DISCONNECTING: return "disconnecting";
            default: return "disconnected";
        }
    }
    private void refreshDiagnostics() {
        if (busy || !permitted()) return;
        StringBuilder text=new StringBuilder("Android ").append(android.os.Build.VERSION.RELEASE);
        try {
            if (adapter==null || !adapter.isEnabled()) {
                diagnostics.setText(text+"\nBluetooth is off or unavailable.");
                return;
            }
            int classic=0, le=0, unknown=0;
            for(BluetoothDevice d:adapter.getBondedDevices()) if(activeWatch(d)) {
                switch(d.getType()) {
                    case BluetoothDevice.DEVICE_TYPE_LE: le++; break;
                    case BluetoothDevice.DEVICE_TYPE_CLASSIC:
                    case BluetoothDevice.DEVICE_TYPE_DUAL: classic++; break;
                    default: unknown++;
                }
            }
            text.append("\nActive 3 paired by name   ")
                .append(classic+le+unknown==0 ? "no match" :
                    "classic/dual "+classic+" • LE "+le+(unknown>0?" • unknown "+unknown:""));
            int hfp=adapter.getProfileConnectionState(BluetoothProfile.HEADSET);
            text.append("\nPhone headset profile   ").append(profileState(hfp));
            if (hfpProxy!=null) {
                int count=0, active=0;
                for(BluetoothDevice d:hfpProxy.getConnectedDevices()) {
                    count++;
                    if(activeWatch(d)) active++;
                }
                text.append("\nActive 3 on headset profile   ")
                    .append(active>0?"yes":count==0?"no headsets":"no name match");
            }
            if (android.os.Build.VERSION.SDK_INT>=33)
                text.append("\nLE Audio profile   ").append(profileState(
                    adapter.getProfileConnectionState(BluetoothProfile.LE_AUDIO)));
            int outputs=0, inputs=0;
            for(AudioDeviceInfo d:audio.getDevices(AudioManager.GET_DEVICES_ALL)) if(headset(d)) {
                if(d.isSource()) inputs++;
                if(d.isSink()) outputs++;
            }
            text.append("\nBluetooth audio ports   ").append(inputs).append(" in • ").append(outputs).append(" out");
            text.append("\nSelectable call routes   ").append(devices.size());
            diagnostics.setText(text.toString());
        } catch(RuntimeException failure) {
            diagnostics.setText(text+"\nProfile details unavailable ("+failure.getClass().getSimpleName()+")");
        }
    }
    private final BluetoothProfile.ServiceListener listener=new BluetoothProfile.ServiceListener() {
        @Override public void onServiceConnected(int kind,BluetoothProfile proxy) {
            if(!visible) {
                adapter.closeProfileProxy(kind,proxy);
                return;
            }
            hfpProxy=proxy;
            refreshDiagnostics();
        }
        @Override public void onServiceDisconnected(int kind) {
            hfpProxy=null;
            if(visible) refreshDiagnostics();
        }
    };
    private final Runnable changed=()->{if(visible && !busy && permitted()) scan();};
    private final AudioDeviceCallback callback=new AudioDeviceCallback() {
        @Override public void onAudioDevicesAdded(AudioDeviceInfo[] ignored) { scheduleScan(); }
        @Override public void onAudioDevicesRemoved(AudioDeviceInfo[] ignored) { scheduleScan(); }
    };
    private void scheduleScan() {
        if(!visible || busy || !permitted()) return;
        status.removeCallbacks(changed);
        status.postDelayed(changed,500);
    }
    @Override protected void onStart() {
        super.onStart();
        visible=true;
        audio.registerAudioDeviceCallback(callback,null);
    }
    @Override protected void onResume() {
        super.onResume();
        if(permitted() && !busy) scan();
    }
    @Override protected void onStop() {
        visible=false;
        status.removeCallbacks(changed);
        audio.unregisterAudioDeviceCallback(callback);
        if(hfpProxy!=null) adapter.closeProfileProxy(BluetoothProfile.HEADSET,hfpProxy);
        hfpProxy=null;
        binding=false;
        super.onStop();
    }
    private void scan() {
        if(busy || !permitted()) return;
        int selected=picker.getSelectedItemPosition();
        int prior=selected>=0 && selected<devices.size()?devices.get(selected).getId():-1;
        int index=0;
        devices.clear();
        List<String> names=new ArrayList<>();
        for(AudioDeviceInfo d:audio.getAvailableCommunicationDevices()) if(headset(d)) {
            if(d.getId()==prior) index=devices.size();
            devices.add(d);
            names.add(d.getProductName()+"  ("+(d.getType()==AudioDeviceInfo.TYPE_BLUETOOTH_SCO?"HFP":"LE")+")");
        }
        picker.setAdapter(new ArrayAdapter<>(this,android.R.layout.simple_spinner_dropdown_item,names));
        if(!devices.isEmpty()) picker.setSelection(index);
        start.setEnabled(!devices.isEmpty());
        status.setText(devices.isEmpty()?"No selectable Bluetooth call route. Check Calls in Android’s Bluetooth settings for the watch.":"Select your watch before testing. Finish other calls first.");
        refreshDiagnostics();
        if(adapter!=null && !binding && hfpProxy==null) {
            try { binding=adapter.getProfileProxy(this,listener,BluetoothProfile.HEADSET); }
            catch(RuntimeException ignored) { binding=false; }
        }
    }
    private void begin() {
        int i=picker.getSelectedItemPosition();
        if(busy || i<0 || i>=devices.size() || !permitted()) return;
        if(audio.getMode()!=AudioManager.MODE_NORMAL) {
            status.setText("Finish the other audio session first."); return;
        }
        AudioDeviceInfo device=devices.get(i);
        status.removeCallbacks(changed);
        busy=running=true;
        start.setEnabled(false); refresh.setEnabled(false); picker.setEnabled(false);
        getWindow().addFlags(WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON);
        new Thread(()->runTest(device),"watch-audio").start();
    }
    private void say(String s) {
        runOnUiThread(()->{if(running) status.setText(s);});
    }
    private void cancel() { running=false; }
    @Override protected void onPause() { cancel(); super.onPause(); }
    private boolean selected(AudioDeviceInfo d) {
        AudioDeviceInfo current=audio.getCommunicationDevice();
        return running && current!=null && current.getId()==d.getId() &&
            audio.getMode()==AudioManager.MODE_IN_COMMUNICATION;
    }
    private static boolean inputMatches(AudioDeviceInfo input,AudioDeviceInfo output) {
        if(!headset(input) || input.getType()!=output.getType()) return false;
        String a=input.getAddress(), b=output.getAddress();
        return a.isEmpty() || b.isEmpty() || a.equalsIgnoreCase(b);
    }
    private boolean routed(AudioRecord rec, AudioTrack track, AudioDeviceInfo d) {
        AudioDeviceInfo out=track.getRoutedDevice();
        return selected(d) && out!=null && out.getId()==d.getId() && inputMatches(rec.getRoutedDevice(),d);
    }
    private void runTest(AudioDeviceInfo d) {
        String result="Test stopped";
        try { result=measure(d); }
        catch(RuntimeException e) { result="Audio test failed ("+e.getClass().getSimpleName()+")"; }
        finally {
            try { audio.clearCommunicationDevice(); } catch(RuntimeException ignored) {}
            try { audio.setMode(AudioManager.MODE_NORMAL); } catch(RuntimeException ignored) {}
        }
        final String message=result;
        runOnUiThread(()->{
            status.setText(running?message:"Test stopped");
            running=busy=false;
            getWindow().clearFlags(WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON);
            start.setEnabled(permitted()); refresh.setEnabled(true); picker.setEnabled(true);
        });
    }
    private String measure(AudioDeviceInfo d) {
        say("Connecting to the watch…");
        audio.setMode(AudioManager.MODE_IN_COMMUNICATION);
        if(!audio.setCommunicationDevice(d)) return "Android declined the watch route.";
        long until=SystemClock.elapsedRealtime()+30000;
        while(!selected(d) && running && SystemClock.elapsedRealtime()<until) SystemClock.sleep(60);
        if(!selected(d)) return "Watch audio route unavailable.";
        AudioRecord rec=null; AudioTrack track=null;
        short[] block=new short[BLOCK], captured=new short[3*RATE], silence=new short[BLOCK];
        try {
            int pcm=AudioFormat.ENCODING_PCM_16BIT, in=AudioFormat.CHANNEL_IN_MONO, out=AudioFormat.CHANNEL_OUT_MONO;
            rec=new AudioRecord(MediaRecorder.AudioSource.VOICE_COMMUNICATION,RATE,in,pcm,
                Math.max(8192, AudioRecord.getMinBufferSize(RATE,in,pcm)));
            track=new AudioTrack.Builder().setAudioAttributes(new AudioAttributes.Builder()
                .setUsage(AudioAttributes.USAGE_VOICE_COMMUNICATION).setContentType(AudioAttributes.CONTENT_TYPE_SPEECH).build())
                .setAudioFormat(new AudioFormat.Builder().setEncoding(pcm).setSampleRate(RATE).setChannelMask(out).build())
                .setBufferSizeInBytes(Math.max(4096,AudioTrack.getMinBufferSize(RATE,out,pcm))).build();
            track.play(); rec.startRecording();
            until=SystemClock.elapsedRealtime()+3500;
            while(selected(d) && SystemClock.elapsedRealtime()<until && !routed(rec,track,d)) {
                track.write(silence,0,BLOCK,AudioTrack.WRITE_NON_BLOCKING);
                rec.read(block,0,BLOCK,AudioRecord.READ_NON_BLOCKING);
                SystemClock.sleep(20);
            }
            if(!routed(rec,track,d)) return "Could not confirm both Bluetooth routes. No replay.";
            say("Speak into the watch now • 3 seconds");
            int pos=0,peak=0;
            until=SystemClock.elapsedRealtime()+5000;
            while(pos<captured.length && SystemClock.elapsedRealtime()<until) {
                if(!routed(rec,track,d)) return "Bluetooth route changed during capture.";
                int n=rec.read(block,0,Math.min(BLOCK,captured.length-pos),AudioRecord.READ_NON_BLOCKING);
                if(n<0) return "Microphone read failed.";
                if(n==0){SystemClock.sleep(5);continue;}
                for(int j=0;j<n;j++) peak=Math.max(peak,Math.abs((int)block[j]));
                System.arraycopy(block,0,captured,pos,n); pos+=n;
                track.write(silence,0,n,AudioTrack.WRITE_NON_BLOCKING);
            }
            if(pos!=captured.length || peak<32) return "No clear microphone signal. Try speaking closer.";
            say("Playing back through the watch…");
            pos=0; until=SystemClock.elapsedRealtime()+5200;
            while(pos<captured.length && SystemClock.elapsedRealtime()<until) {
                if(!routed(rec,track,d)) return "Bluetooth route changed during playback.";
                int n=track.write(captured,pos,Math.min(BLOCK,captured.length-pos),AudioTrack.WRITE_NON_BLOCKING);
                if(n<0) return "Playback write failed.";
                pos+=n;
                if(n==0) SystemClock.sleep(5);
            }
            if(pos!=captured.length) return "Playback timed out.";
            for(int i=0;i<20;i++) { if(!routed(rec,track,d)) return "Watch route interrupted."; SystemClock.sleep(20); }
            return "Bluetooth input and output active. Did you hear the full phrase on your watch?";
        } finally {
            Arrays.fill(block,(short)0); Arrays.fill(captured,(short)0);
            if(rec!=null) rec.release();
            if(track!=null) track.release();
        }
    }
}
