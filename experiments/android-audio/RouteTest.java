package com.paulobrien.muse.audiotest;

import android.Manifest;
import android.app.Activity;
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
    private TextView status;
    private Spinner picker;
    private Button start, refresh;
    private volatile boolean running;
    private boolean busy;
    private static final int RATE = 16000, BLOCK = 320;
    private static final String[] PERMS = {Manifest.permission.RECORD_AUDIO, Manifest.permission.BLUETOOTH_CONNECT};

    @Override public void onCreate(Bundle saved) {
        super.onCreate(saved);
        audio = getSystemService(AudioManager.class);
        ScrollView scroll = new ScrollView(this);
        LinearLayout layout = new LinearLayout(this);
        layout.setOrientation(LinearLayout.VERTICAL);
        int pad = (int)(24 * getResources().getDisplayMetrics().density);
        layout.setPadding(pad, 2*pad, pad, 2*pad);
        scroll.addView(layout);
        setContentView(scroll);
        label(layout,"Muse   /   Audio lab",28);
        label(layout,"Enable Bluetooth calls in Zepp. Select the Active 3 Premium. Keep this screen open and the phone away from your mouth.",17);
        picker = new Spinner(this);
        layout.addView(picker);
        refresh = button(layout,"Find Bluetooth devices", v -> {
            if (permitted()) scan(); else requestPermissions(PERMS,1);
        });
        start = button(layout,"Test watch audio",v -> begin());
        start.setEnabled(false);
        button(layout,"Stop",v -> cancel());
        status = label(layout,"Allow nearby devices and microphone access to start. No phone call, network or saved recording.",18);
        label(layout,"Speak for three seconds when prompted. Listen for your voice on the watch. Check whether the Muse watch screen stays visible.",16);
        if (permitted()) scan();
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
    private void scan() {
        if(busy) return;
        devices.clear();
        List<String> names=new ArrayList<>();
        for(AudioDeviceInfo d:audio.getAvailableCommunicationDevices()) if(headset(d)) {
            devices.add(d);
            names.add(d.getProductName()+"  ("+(d.getType()==AudioDeviceInfo.TYPE_BLUETOOTH_SCO?"HFP":"LE")+")");
        }
        picker.setAdapter(new ArrayAdapter<>(this,android.R.layout.simple_spinner_dropdown_item,names));
        start.setEnabled(!devices.isEmpty());
        status.setText(devices.isEmpty()?"No Bluetooth call device found. In Zepp enable Phone → Bluetooth calls, then try again.":"Select the watch. Run the test outside a call.");
    }
    private void begin() {
        int i=picker.getSelectedItemPosition();
        if(busy || i<0 || i>=devices.size() || !permitted()) return;
        if(audio.getMode()!=AudioManager.MODE_NORMAL) {
            status.setText("Finish the other audio session first."); return;
        }
        AudioDeviceInfo device=devices.get(i);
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
        long until=SystemClock.elapsedRealtime()+10000;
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
