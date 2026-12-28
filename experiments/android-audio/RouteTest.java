package com.paulobrien.muse.audiotest;

import android.Manifest;
import android.app.Activity;
import android.bluetooth.BluetoothAdapter;
import android.bluetooth.BluetoothDevice;
import android.bluetooth.BluetoothHeadset;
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

/** Foreground only. No stored audio, network or automatic start. */
public final class RouteTest extends Activity {
    private AudioManager audio;
    private final List<AudioDeviceInfo> devices = new ArrayList<>();
    private TextView status, diagnostics;
    private BluetoothAdapter adapter;
    private BluetoothProfile hfpProxy;
    private boolean visible, binding;
    private Spinner picker;
    private Button start, refresh, probe, telecom;
    private java.util.function.BooleanSupplier callRoute;
    public static final class LabConnectionService extends android.telecom.ConnectionService {}
    private CheckBox alternate, requestSwitch;
    private boolean allowSwitch;
    private int source;
    private boolean keepResult;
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
        label(layout,"Muse   /   Audio lab 0.8",28);
        label(layout,"Local call test. No number dialled or audio uploaded. Listen for a beep, then speak when prompted.",17);
        requestSwitch=new CheckBox(this);
        requestSwitch.setText("Request watch route after 3 seconds");
        if(android.os.Build.VERSION.SDK_INT>=34) layout.addView(requestSwitch);
        telecom=button(layout,"Test Active 3 via Telecom",v -> begin(true,true));
        telecom.setEnabled(false);
        if(android.os.Build.VERSION.SDK_INT<34) telecom.setVisibility(View.GONE);
        button(layout,"Stop",v -> cancel());
        status=label(layout,"Use Find Bluetooth devices to grant mic and nearby device access.",18);
        diagnostics=label(layout,"Checking the headset profile...",16);
        diagnostics.setTextColor(0xff8edbd3);
        alternate=new CheckBox(this);
        alternate.setText("Recognition mic preset for the older test");
        alternate.setChecked(true);
        layout.addView(alternate);
        probe = button(layout,"Older headset test",v -> begin(true,false));
        probe.setEnabled(false);
        refresh = button(layout,"Find Bluetooth devices", v -> {
            if (permitted()) scan(); else requestPermissions(PERMS,1);
        });
        picker = new Spinner(this);
        layout.addView(picker);
        start = button(layout,"Test selected route",v -> begin(false,false));
        start.setEnabled(false);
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
        if(code==2) {
            keepResult=true;
            status.setText(checkSelfPermission(Manifest.permission.POST_NOTIFICATIONS)==PackageManager.PERMISSION_GRANTED
                ?"Ready. Tap Test Active 3 via Telecom again."
                :"Enable notifications to get the call end button.");
            return;
        }
        if(permitted()) scan();
        else status.setText("Grant both permissions to run the test.");
    }
    private static boolean headset(AudioDeviceInfo d) {
        return d!=null && (d.getType()==AudioDeviceInfo.TYPE_BLUETOOTH_SCO ||
            d.getType()==AudioDeviceInfo.TYPE_BLE_HEADSET);
    }
    private static boolean activeWatch(BluetoothDevice device) {
        return activeName(device.getName());
    }
    static boolean activeName(String name) {
        if(name==null) return false;
        String normal=name.toLowerCase(java.util.Locale.ROOT).replaceAll("[^a-z0-9]","");
        return normal.matches(".*active3(?![0-9]).*");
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
                BluetoothDevice target=null;
                for(BluetoothDevice d:hfpProxy.getConnectedDevices()) {
                    count++;
                    if(activeWatch(d)) { active++; target=d; }
                }
                text.append("\nActive 3 on headset profile   ")
                    .append(active>1?"multiple matches":active==1?"yes":count==0?"no headsets":"no name match");
                if(active==1 && hfpProxy instanceof BluetoothHeadset)
                    text.append("\nActive voice mode   ").append(
                        ((BluetoothHeadset)hfpProxy).isVoiceRecognitionSupported(target)?"supported":"not advertised");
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
        if(!busy) closeHeadset();
        super.onStop();
    }
    private void closeHeadset() {
        if(hfpProxy!=null) adapter.closeProfileProxy(BluetoothProfile.HEADSET,hfpProxy);
        hfpProxy=null;
        binding=false;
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
        probe.setEnabled(true);
        telecom.setEnabled(android.os.Build.VERSION.SDK_INT>=34);
        if(!keepResult) status.setText(android.os.Build.VERSION.SDK_INT>=34
            ?"Keep only the Active connected for calls. Zero idle routes is OK."
            :"Use Older headset test or select a route below.");
        refreshDiagnostics();
        refresh.setText("Refresh Bluetooth status");
        if(adapter!=null && !binding && hfpProxy==null) {
            try { binding=adapter.getProfileProxy(this,listener,BluetoothProfile.HEADSET); }
            catch(RuntimeException ignored) { binding=false; }
        }
    }
    private void begin(boolean targeted,boolean useTelecom) {
        if(busy || !permitted()) return;
        if(useTelecom) {
            if(android.os.Build.VERSION.SDK_INT<34) return;
            if(checkSelfPermission(Manifest.permission.POST_NOTIFICATIONS)!=PackageManager.PERMISSION_GRANTED) {
                requestPermissions(new String[]{Manifest.permission.POST_NOTIFICATIONS},2);
                return;
            }
        }
        int i=picker.getSelectedItemPosition();
        if(!targeted && (i<0 || i>=devices.size())) return;
        keepResult=true;
        if(audio.getMode()!=AudioManager.MODE_NORMAL) {
            status.setText("Finish the other audio session first."); return;
        }
        if(targeted && !(hfpProxy instanceof BluetoothHeadset)) {
            status.setText("Waiting for the headset profile. Tap Find Bluetooth devices and retry."); return;
        }
        AudioDeviceInfo device=targeted?null:devices.get(i);
        BluetoothHeadset profile=targeted?(BluetoothHeadset)hfpProxy:null;
        status.removeCallbacks(changed);
        telecom.setEnabled(false);
        source=!useTelecom && alternate.isChecked()?MediaRecorder.AudioSource.VOICE_RECOGNITION:
            MediaRecorder.AudioSource.VOICE_COMMUNICATION;
        allowSwitch=requestSwitch.isChecked();
        requestSwitch.setEnabled(false);
        alternate.setEnabled(false);
        busy=running=true;
        probe.setEnabled(false); start.setEnabled(false); refresh.setEnabled(false); picker.setEnabled(false);
        getWindow().addFlags(WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON);
        new Thread(()->runTest(device,profile,useTelecom),"watch-audio").start();
    }
    private void say(String s) {
        runOnUiThread(()->{if(running) status.setText(s);});
    }
    private void cancel() { running=false; }
    @Override protected void onPause() { cancel(); super.onPause(); }
    private boolean selected(AudioDeviceInfo d) {
        if(callRoute!=null) return running && callRoute.getAsBoolean();
        AudioDeviceInfo current=audio.getCommunicationDevice();
        return running && current!=null && current.getId()==d.getId() &&
            audio.getMode()==AudioManager.MODE_IN_COMMUNICATION;
    }
    private static boolean inputMatches(AudioDeviceInfo input,AudioDeviceInfo output) {
        if(!headset(input) || input.getType()!=output.getType()) return false;
        String a=input.getAddress(), b=output.getAddress();
        return a.isEmpty() || b.isEmpty() || a.equalsIgnoreCase(b);
    }
    private boolean outputReady(AudioTrack track,AudioDeviceInfo d,BluetoothDevice target) {
        AudioDeviceInfo out=track.getRoutedDevice();
        if(callRoute!=null) return selected(d) && matches(out,target);
        return selected(d) && out!=null && out.getId()==d.getId() && (target==null || matches(out,target));
    }
    private boolean routed(AudioRecord rec, AudioTrack track, AudioDeviceInfo d, BluetoothDevice target) {
        if(!outputReady(track,d,target)) return false;
        AudioDeviceInfo input=rec.getRoutedDevice();
        return target==null?inputMatches(input,d):matches(input,target);
    }
    private static boolean known(String address) {
        return address!=null && !address.isEmpty() && !address.equals("02:00:00:00:00:00")
            && !address.equals("00:00:00:00:00:00");
    }
    private static boolean matches(AudioDeviceInfo port,BluetoothDevice target) {
        if(port==null || port.getType()!=AudioDeviceInfo.TYPE_BLUETOOTH_SCO) return false;
        String a=port.getAddress(), b=target.getAddress();
        if(known(a) && known(b)) return a.equalsIgnoreCase(b);
        return activeName(String.valueOf(port.getProductName()));
    }
    private AudioDeviceInfo activeRoute(BluetoothDevice target) {
        AudioDeviceInfo match=null;
        for(AudioDeviceInfo port:audio.getAvailableCommunicationDevices()) {
            if(!matches(port,target)) continue;
            if(match!=null) return null;
            match=port;
        }
        return match;
    }
    private static boolean inUse(BluetoothHeadset profile) {
        for(BluetoothDevice d:profile.getConnectedDevices()) if(profile.isAudioConnected(d)) return true;
        return false;
    }
    private String testActive(BluetoothHeadset profile,boolean useTelecom) {
        BluetoothDevice target=null;
        for(BluetoothDevice d:profile.getConnectedDevices()) if(activeWatch(d)) {
            if(target!=null) return "Several Active 3 headsets connected. Leave only one connected.";
            target=d;
        }
        if(target==null) return "No Active 3 found by name on the headset profile.";
        if(!running || inUse(profile) || audio.getMode()!=AudioManager.MODE_NORMAL)
            return "Another audio session is active.";
        if(useTelecom && android.os.Build.VERSION.SDK_INT>=34) {
            if(profile.getConnectedDevices().size()!=1) return "Keep only the Active 3 connected for calls.";
            final BluetoothDevice watch=target;
            TelecomProbe probeSession=new TelecomProbe(this,()->running,this::say,allowSwitch,()->{
                if(profile.getConnectionState(watch)!=BluetoothProfile.STATE_CONNECTED) return TelecomProbe.DOWN;
                return profile.isAudioConnected(watch)?TelecomProbe.AUDIO:TelecomProbe.UP;
            });
            return probeSession.run(selected->{
                callRoute=selected;
                audioStage=probeSession::trace;
                try { return loopback(null,watch); }
                finally { callRoute=null; audioStage=null; }
            });
        }
        AudioDeviceInfo route=activeRoute(target);
        if(route==null) {
            say("Checking Android communication mode...");
            try {
                audio.setMode(AudioManager.MODE_IN_COMMUNICATION);
                long end=SystemClock.elapsedRealtime()+1500;
                while(running && route==null && SystemClock.elapsedRealtime()<end) {
                    SystemClock.sleep(100);
                    route=activeRoute(target);
                }
            } finally {
                audio.setMode(AudioManager.MODE_NORMAL);
            }
        }
        if(!running) return "Stopped";
        if(route!=null) return "Active route. "+measure(route,target);
        if(!profile.isVoiceRecognitionSupported(target))
            return "No Active route. The watch does not advertise headset voice mode.";
        if(!running || inUse(profile) || audio.getMode()!=AudioManager.MODE_NORMAL)
            return "Audio is busy. Wait a moment and try again.";
        say("Requesting the Active 3 voice channel...");
        if(!profile.startVoiceRecognition(target)) return "Android declined the Active voice request.";
        String result;
        boolean closed=false;
        try {
            result=waitForVoice(profile,target);
        } finally {
            try { closed=profile.stopVoiceRecognition(target); } catch(RuntimeException ignored) {}
        }
        return result+(closed?"":" Voice channel release unconfirmed.");
    }
    private String waitForVoice(BluetoothHeadset profile,BluetoothDevice target) {
        long end=SystemClock.elapsedRealtime()+9000;
        boolean opened=false, other=false;
        while(running && SystemClock.elapsedRealtime()<end) {
            if(profile.isAudioConnected(target)) {
                if(!opened) say("Active voice channel open. Checking the route...");
                opened=true;
                AudioDeviceInfo route=activeRoute(target);
                if(route!=null) return "Voice channel opened. "+measure(route,target);
                for(AudioDeviceInfo d:audio.getAvailableCommunicationDevices()) if(headset(d)) other=true;
            }
            SystemClock.sleep(120);
        }
        if(!opened) return "Request accepted. No Active voice channel within 9 seconds.";
        if(!profile.isAudioConnected(target)) return "Active voice channel opened, then closed before routing.";
        return other?"Voice channel opened. Could not identify a unique Active route."
            :"Voice channel opened. Android still offers no Bluetooth route.";
    }
    private void runTest(AudioDeviceInfo d,BluetoothHeadset profile,boolean useTelecom) {
        String result;
        try { result=profile==null?measure(d,null):testActive(profile,useTelecom); }
        catch(RuntimeException e) { result="Audio test failed ("+e.getClass().getSimpleName()+")"; }
        final String message=result;
        runOnUiThread(()->{
            status.setText(running?message:"Test stopped");
            running=busy=false;
            requestSwitch.setEnabled(true);
            alternate.setEnabled(true);
            getWindow().clearFlags(WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON);
            refresh.setEnabled(true); picker.setEnabled(true);
            if(visible) scan(); else closeHeadset();
        });
    }
    private String measure(AudioDeviceInfo d,BluetoothDevice target) {
        if(!running) return "Stopped";
        try { return loopback(d,target); }
        finally {
            try { audio.clearCommunicationDevice(); } catch(RuntimeException ignored) {}
            try { audio.setMode(AudioManager.MODE_NORMAL); } catch(RuntimeException ignored) {}
        }
    }
    // Queue a short ramped cue between silence blocks. Never use the phone as a fallback.
    private static short[] cue() {
        short[] signal=new short[RATE*16/10];
        int length=RATE/4;
        for(int i=0;i<length;i++) {
            double ramp=Math.min(1,Math.min(i,length-1-i)/160.0);
            signal[RATE+i]=(short)(3500*ramp*Math.sin(2*Math.PI*800*i/RATE));
        }
        return signal;
    }
    private static final class Signal {
        int samples,peak,nonzero,recent;
        boolean policyKnown,silenced,muted;
        void add(short[] data,int n) {
            for(int j=0;j<n;j++) {
                int v=Math.abs((int)data[j]);
                if(v>0) nonzero++;
                peak=Math.max(peak,v);
                recent=Math.max(recent,v);
            }
            samples+=n;
        }
        String summary() {
            return samples+" / "+(3*RATE)+" samples, peak "+peak+", "+nonzero+" nonzero\n"+
                "Android silenced: "+(silenced?"yes":policyKnown?"no":"unknown")+
                "   Mic muted: "+(muted?"yes":"no");
        }
        String issue() {
            if(muted) return "Mic mute detected.";
            if(silenced) return "Android silenced this recorder.";
            if(samples==0) return "No samples arrived.";
            if(samples<3*RATE) return "Recording timed out.";
            if(nonzero==0) return "All samples were zero.";
            if(peak<32) return "Very low input level.";
            return null;
        }
    }
    private void inspect(AudioRecord rec,Signal signal) {
        signal.muted|=audio.isMicrophoneMute();
        try {
            AudioRecordingConfiguration config=rec.getActiveRecordingConfiguration();
            if(config!=null) {
                signal.policyKnown=true;
                signal.silenced|=config.isClientSilenced();
            }
        } catch(RuntimeException ignored) { /* Optional platform diagnostic. */ }
    }
    private java.util.function.Consumer<String> audioStage;
    private void mark(String label) {
        if(audioStage!=null) audioStage.accept(label);
    }
    private String loopback(AudioDeviceInfo d,BluetoothDevice target) {
        say("Connecting to the watch…");
        long until;
        // Telecom owns call routing. Never start SCO or override device selection in that mode.
        if(callRoute==null) {
            audio.setMode(AudioManager.MODE_IN_COMMUNICATION);
            if(!audio.setCommunicationDevice(d)) return "Android declined the watch route.";
            until=SystemClock.elapsedRealtime()+30000;
            while(!selected(d) && running && SystemClock.elapsedRealtime()<until) SystemClock.sleep(60);
        }
        if(!selected(d)) return "Watch audio route unavailable.";
        AudioRecord rec=null; AudioTrack track=null;
        short[] block=new short[BLOCK], captured=new short[3*RATE], silence=new short[BLOCK];
        try {
            int pcm=AudioFormat.ENCODING_PCM_16BIT, in=AudioFormat.CHANNEL_IN_MONO, out=AudioFormat.CHANNEL_OUT_MONO;
            mark("build");
            track=new AudioTrack.Builder().setAudioAttributes(new AudioAttributes.Builder()
                .setUsage(AudioAttributes.USAGE_VOICE_COMMUNICATION).setContentType(AudioAttributes.CONTENT_TYPE_SPEECH).build())
                .setAudioFormat(new AudioFormat.Builder().setEncoding(pcm).setSampleRate(RATE).setChannelMask(out).build())
                .setBufferSizeInBytes(Math.max(4096,AudioTrack.getMinBufferSize(RATE,out,pcm))).build();
            say("Checking watch speaker route...");
            if(!selected(d)) return "Route lost before playback.";
            mark("play");
            track.play();
            until=SystemClock.elapsedRealtime()+3500;
            while(selected(d) && !outputReady(track,d,target) && SystemClock.elapsedRealtime()<until) {
                if(track.write(silence,0,BLOCK,AudioTrack.WRITE_NON_BLOCKING)<0) return "Speaker startup failed.";
                SystemClock.sleep(20);
            }
            if(!outputReady(track,d,target)) return "No confirmed watch output. Beep skipped.";
            mark("output");
            say("Listen for the watch beep...");
            short[] signal=cue();
            int sent=0, head=track.getPlaybackHeadPosition();
            boolean toneQueued=false;
            until=SystemClock.elapsedRealtime()+3200;
            while(sent<signal.length && SystemClock.elapsedRealtime()<until) {
                if(!outputReady(track,d,target)) return "Speaker route changed before mic test.";
                int n=track.write(signal,sent,Math.min(BLOCK,signal.length-sent),AudioTrack.WRITE_NON_BLOCKING);
                if(n<0) return "Watch output write failed.";
                sent+=n;
                if(!toneQueued && sent>RATE) { toneQueued=true; mark("tone queued"); }
                if(n==0) SystemClock.sleep(5);
            }
            if(sent!=signal.length) return "Watch output stalled before mic test.";
            // Drain the cue before starting the input, so it cannot count as speech.
            while(track.getPlaybackHeadPosition()-head<signal.length && SystemClock.elapsedRealtime()<until) {
                if(!outputReady(track,d,target)) return "Speaker route changed during beep.";
                SystemClock.sleep(10);
            }
            boolean advanced=track.getPlaybackHeadPosition()-head>=signal.length;
            String report=(source==MediaRecorder.AudioSource.VOICE_RECOGNITION?"Recognition":"Communication")+
                " / beep "+(advanced?"processed":"unconfirmed")+"\n";
            if(!outputReady(track,d,target)) return report+"Watch output lost.";
            say("Checking watch mic...");
            rec=new AudioRecord(source,RATE,in,pcm,Math.max(8192,AudioRecord.getMinBufferSize(RATE,in,pcm)));
            if(target!=null && callRoute==null) {
                AudioDeviceInfo input=null;
                for(AudioDeviceInfo port:audio.getDevices(AudioManager.GET_DEVICES_INPUTS)) {
                    if(matches(port,target)) {
                        if(input!=null) return report+"Multiple matching inputs. No capture.";
                        input=port;
                    }
                }
                if(input!=null) rec.setPreferredDevice(input);
            }
            if(!outputReady(track,d,target)) return report+"Watch output lost before capture.";
            mark("mic");
            rec.startRecording();
            until=SystemClock.elapsedRealtime()+3500;
            while(selected(d) && SystemClock.elapsedRealtime()<until && !routed(rec,track,d,target)) {
                track.write(silence,0,BLOCK,AudioTrack.WRITE_NON_BLOCKING);
                rec.read(block,0,BLOCK,AudioRecord.READ_NON_BLOCKING);
                SystemClock.sleep(20);
            }
            if(!routed(rec,track,d,target)) return report+"Could not confirm both watch routes. No replay.";
            int pos=0;
            Signal stats=new Signal();
            long lastFeed=SystemClock.elapsedRealtime(), next=lastFeed;
            until=lastFeed+5000;
            while(pos<captured.length && SystemClock.elapsedRealtime()<until) {
                if(!routed(rec,track,d,target)) return report+"Route changed during capture.\n"+stats.summary();
                long now=SystemClock.elapsedRealtime();
                if(now>=next) {
                    inspect(rec,stats);
                    say("Speak now   "+(3-pos/RATE)+" s left\nLevel "+stats.recent+"   Samples "+pos);
                    stats.recent=0;
                    next=now+200;
                }
                int n=rec.read(block,0,Math.min(BLOCK,captured.length-pos),AudioRecord.READ_NON_BLOCKING);
                if(n<0) return report+"Microphone read error "+n+"\n"+stats.summary();
                if(n==0){
                    if(now-lastFeed>=20) {
                        track.write(silence,0,BLOCK,AudioTrack.WRITE_NON_BLOCKING);
                        lastFeed=now;
                    }
                    SystemClock.sleep(5);continue;
                }
                stats.add(block,n);
                System.arraycopy(block,0,captured,pos,n); pos+=n;
                track.write(silence,0,n,AudioTrack.WRITE_NON_BLOCKING);
                lastFeed=now;
            }
            inspect(rec,stats);
            report+=stats.summary()+"\n";
            String issue=stats.issue();
            if(issue!=null) return report+issue+" No replay.";
            say("Playing back through the watch...");
            pos=0; until=SystemClock.elapsedRealtime()+5200;
            while(pos<captured.length && SystemClock.elapsedRealtime()<until) {
                if(!routed(rec,track,d,target)) return report+"Bluetooth route changed during playback.";
                int n=track.write(captured,pos,Math.min(BLOCK,captured.length-pos),AudioTrack.WRITE_NON_BLOCKING);
                if(n<0) return report+"Playback write failed.";
                pos+=n;
                if(n==0) SystemClock.sleep(5);
            }
            if(pos!=captured.length) return report+"Playback timed out.";
            for(int i=0;i<20;i++) { if(!routed(rec,track,d,target)) return report+"Watch route interrupted."; SystemClock.sleep(20); }
            return report+"Replay submitted. Did you hear it on the watch?";
        } finally {
            Arrays.fill(block,(short)0); Arrays.fill(captured,(short)0);
            if(rec!=null) rec.release();
            if(track!=null) track.release();
        }
    }
}
