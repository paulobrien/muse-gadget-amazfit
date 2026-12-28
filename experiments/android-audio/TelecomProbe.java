package com.paulobrien.muse.audiotest;

import android.app.Notification;
import android.app.NotificationChannel;
import android.app.NotificationManager;
import android.app.PendingIntent;
import android.app.Person;
import android.app.Service;
import android.content.pm.ServiceInfo;
import android.content.BroadcastReceiver;
import android.content.ComponentName;
import android.content.Context;
import android.content.Intent;
import android.content.IntentFilter;
import android.net.Uri;
import android.os.Bundle;
import android.os.Handler;
import android.os.Looper;
import android.os.OutcomeReceiver;
import android.os.SystemClock;
import android.telecom.*;
import java.util.ArrayList;
import java.util.Collections;
import java.util.List;
import java.util.UUID;
import java.util.concurrent.Executor;
import java.util.function.BooleanSupplier;
import java.util.function.Consumer;
import java.util.function.Function;
import java.util.function.IntSupplier;

/** Android 14+. One user-initiated, self-managed loopback. No dial intent or remote party. */
final class TelecomProbe implements CallControlCallback, CallEventCallback {
    private static final String CHANNEL="lab-local-call";
    private static final int NOTICE=501;
    private final Context app;
    private final Handler main=new Handler(Looper.getMainLooper());
    private final Executor executor;
    private final NotificationManager notifications;
    private final BooleanSupplier running;
    private final Consumer<String> say;
    private final String action="com.paulobrien.muse.audiotest.END."+UUID.randomUUID();
    private final BroadcastReceiver hangup=new BroadcastReceiver() {
        @Override public void onReceive(Context c,Intent i) {
            if(action.equals(i.getAction())) finish("Ended from notification.");
        }
    };
    // Session state changes run on main. Only these fields cross to the audio worker.
    private volatile boolean ready, ended, released;
    private volatile String failure, stage="adding the local call";
    private boolean bound, active, requested, closing;
    // Main thread only. A late service launch cannot take over a different call.
    private static TelecomProbe owner;
    private CallService service;
    private CallControl control;
    private CallEndpoint current, chosen;
    private List<CallEndpoint> endpoints=Collections.emptyList();
    private final boolean allowSwitch;
    private final IntSupplier linkState;
    private final long origin=SystemClock.elapsedRealtime();
    private final List<String> events=new ArrayList<>();
    private int previousLink=-1;
    private final RouteWindow window=new RouteWindow();
    private boolean switchWindow, selectedOnce;
    private final Runnable enableSwitch=()->{ switchWindow=true; route(); };
    private final Runnable watchdog=()->finish("Timed out while "+stage+".");

    TelecomProbe(Context c,BooleanSupplier running,Consumer<String> say,boolean allowSwitch,IntSupplier linkState) {
        this.allowSwitch=allowSwitch;
        this.linkState=linkState;
        app=c.getApplicationContext();
        executor=app.getMainExecutor();
        notifications=app.getSystemService(NotificationManager.class);
        this.running=running;
        this.say=say;
    }

    synchronized void trace(String label) {
        long ms=SystemClock.elapsedRealtime()-origin;
        if(events.size()==16) events.remove(0);
        events.add((ms/1000)+"."+(ms/100%10)+(ms/10%10)+" "+label);
    }
    private synchronized String history() { return String.join(" / ",events); }
    // Observe the call profile and the audio channel independently. Never reconnect either.
    static final int DOWN=0, UP=1, AUDIO=2, UNKNOWN=3;
    private synchronized int sample() {
        int state;
        try { state=linkState.getAsInt(); } catch(RuntimeException ignored) { state=UNKNOWN; }
        if(state!=previousLink) {
            trace(state==AUDIO?"audio up":state==UP?"HFP only":state==DOWN?"HFP down":"HFP unknown");
            previousLink=state;
        }
        return state;
    }
    private RouteWindow.Step observe(boolean worker, int link) {
        RouteWindow.Step step=window.observe(SystemClock.elapsedRealtime(),ready,link==AUDIO,worker);
        if(step==RouteWindow.Step.SETTLING) {
            trace("hold");
            stage="checking route stability";
            say.accept("Checking the watch route for 2 seconds. No audio yet.");
        } else if(step==RouteWindow.Step.LOST) {
            trace("lost");
            stage="waiting for the watch route to return";
            say.accept("Route lost before playback. Waiting for Android...");
        }
        return step;
    }
    private void linkLost() {
        if(!ended) finish("Watch call connection lost. Tap the Active in Bluetooth settings.");
    }

    // Worker entry point. Never block Android's Telecom callbacks on audio or vice versa.
    String run(Function<BooleanSupplier,String> audio) {
        String result="Stopped";
        if(sample()!=UP) return "Check the Active call connection before testing.";
        main.post(this::start);
        try {
            long deadline=SystemClock.elapsedRealtime()+(allowSwitch?20000:12000);
            while(running.getAsBoolean() && !ended && SystemClock.elapsedRealtime()<deadline) {
                int state=sample();
                if(state==DOWN || state==UNKNOWN) {
                    main.post(this::linkLost);
                    break;
                }
                RouteWindow.Step step=observe(true,state);
                if(step==RouteWindow.Step.STOP) {
                    result="Watch audio dropped before the player opened. No mic or beep.";
                    break;
                }
                if(step==RouteWindow.Step.START && running.getAsBoolean() && ready && !ended) {
                    trace("stable");
                    stage="testing watch audio";
                    result=audio.apply(()->ready && !ended);
                    break;
                }
                SystemClock.sleep(ready?40:80);
            }
            if(!ended && running.getAsBoolean() && result.equals("Stopped"))
                result="Timed out while "+stage+".";
        } finally {
            main.post(()->finish(null));
            long until=SystemClock.elapsedRealtime()+3500;
            while(!released && SystemClock.elapsedRealtime()<until) SystemClock.sleep(40);
        }
        sample();
        return "Telecom / "+(failure==null?result:failure)+"\n"+history()+
            (released?"":"\nCall end unconfirmed. Check the call notification.");
    }

    private void start() {
        if(!running.getAsBoolean()) { finish(null); return; }
        String step="Registration";
        try {
            if(owner!=null) { finish("End the previous local call first."); return; }
            TelecomManager tm=app.getSystemService(TelecomManager.class);
            if(tm==null) { finish("Telecom unavailable."); return; }
            notifications.createNotificationChannel(new NotificationChannel(
                CHANNEL,"Local audio test",NotificationManager.IMPORTANCE_LOW));
            if(!notifications.areNotificationsEnabled() ||
                notifications.getNotificationChannel(CHANNEL).getImportance()==NotificationManager.IMPORTANCE_NONE) {
                finish("Enable Audio Lab call notifications first."); return;
            }
            PhoneAccountHandle handle=new PhoneAccountHandle(
                new ComponentName(app,app.getPackageName()),"local-echo");
            tm.registerPhoneAccount(PhoneAccount.builder(handle,"Muse Audio Lab")
                .setCapabilities(PhoneAccount.CAPABILITY_SUPPORTS_TRANSACTIONAL_OPERATIONS)
                .addSupportedUriScheme("muse-audio").build());
            CallAttributes attrs=new CallAttributes.Builder(handle,CallAttributes.DIRECTION_OUTGOING,
                "Muse audio test",Uri.parse("muse-audio:local"))
                .setCallType(CallAttributes.AUDIO_CALL).setCallCapabilities(0).build();
            step="Add call";
            app.registerReceiver(hangup,new IntentFilter(action),Context.RECEIVER_NOT_EXPORTED);
            bound=true;
            main.postDelayed(watchdog,35000);
            if(!running.getAsBoolean()) { finish(null); return; }
            say.accept("Starting local Telecom call...");
            tm.addCall(attrs,executor,new OutcomeReceiver<CallControl,CallException>() {
                @Override public void onResult(CallControl call) {
                    control=call;
                    trace("added");
                    if(ended || !running.getAsBoolean()) { finish(null); return; }
                    if(owner!=null) { finish("An earlier local call is still closing."); return; }
                    owner=TelecomProbe.this;
                    stage="starting the call service";
                    try {
                        Intent launch=new Intent(app,CallService.class).setAction(action);
                        if(app.startForegroundService(launch)==null) finish("Call service unavailable.");
                    } catch(RuntimeException e) { fail("Start call service",e); }
                }
                @Override public void onError(CallException e) { fail("Add call",e); }
            },this,this);
        } catch(RuntimeException e) { fail(step,e); }
    }

    /** Notification and call lifetime only. The visible activity still owns all audio. */
    public static final class CallService extends Service {
        private TelecomProbe session;
        @Override public android.os.IBinder onBind(Intent unused) { return null; }
        @Override public int onStartCommand(Intent intent,int flags,int startId) {
            TelecomProbe next=owner;
            if(next==null || intent==null || !next.action.equals(intent.getAction())) {
                if(session==null) stopSelfResult(startId);
                return START_NOT_STICKY;
            }
            if(session==next) return START_NOT_STICKY;
            session=next;
            next.service=this;
            next.promote(this);
            return START_NOT_STICKY;
        }
        @Override public void onDestroy() {
            if(session!=null && session.service==this) {
                session.service=null;
                session.finish("Android stopped the call service.");
            }
            super.onDestroy();
        }
    }

    private void promote(CallService host) {
        if(ended || !running.getAsBoolean()) { finish(null); return; }
        Notification note;
        try { note=callNotification(); }
        catch(RuntimeException e) { fail("Build notification",e); return; }
        try { host.startForeground(NOTICE,note,ServiceInfo.FOREGROUND_SERVICE_TYPE_PHONE_CALL); }
        catch(RuntimeException e) { fail("Post call notification",e); return; }
        stage="activating the call";
        try {
            control.setActive(executor,transaction("Activate",()->{
                active=true;
                trace("active");
                if(allowSwitch) main.postDelayed(enableSwitch,3000);
                stage="waiting for a Bluetooth call endpoint";
                say.accept("Call active. Looking for the Active 3...");
                route();
            }));
        } catch(RuntimeException e) { fail("Set active",e); }
    }

    private Notification callNotification() {
        Person person=new Person.Builder().setName("Muse local audio test").build();
        Intent end=new Intent(action).setPackage(app.getPackageName());
        PendingIntent button=PendingIntent.getBroadcast(app,0,end,
            PendingIntent.FLAG_IMMUTABLE | PendingIntent.FLAG_UPDATE_CURRENT);
        return new Notification.Builder(app,CHANNEL)
            .setForegroundServiceBehavior(Notification.FOREGROUND_SERVICE_IMMEDIATE)
            .setSmallIcon(android.R.drawable.sym_action_call)
            .setStyle(Notification.CallStyle.forOngoingCall(person,button))
            .setOngoing(true).setOnlyAlertOnce(true).setCategory(Notification.CATEGORY_CALL)
            .setContentText("Local speaker and microphone check").build();
    }

    private OutcomeReceiver<Void,CallException> transaction(String op,Runnable success) {
        return new OutcomeReceiver<Void,CallException>() {
            @Override public void onResult(Void unused) { if(!ended) success.run(); }
            @Override public void onError(CallException e) { if(!ended) fail(op,e); }
        };
    }
    private void fail(String op,Exception e) {
        String reason=e.getClass().getSimpleName();
        if(e instanceof CallException) reason="Telecom "+((CallException)e).getCode();
        else {
            // Do not display raw exception messages containing device or account identifiers.
            String detail=String.valueOf(e.getMessage()).toLowerCase(java.util.Locale.ROOT);
            if(detail.contains("callstyle")) reason+=" / CallStyle";
            else if(detail.contains("foreground service")) reason+=" / foreground service";
            else if(detail.contains("channel")) reason+=" / channel";
            else if(detail.contains("icon")) reason+=" / icon";
            for(StackTraceElement frame:e.getStackTrace()) {
                String cls=frame.getClassName();
                if(!cls.startsWith("android.") || cls.startsWith("android.os.")) continue;
                reason+="\n"+cls.substring(cls.lastIndexOf('.')+1)+"."+frame.getMethodName();
                break;
            }
        }
        finish(op+" failed ("+reason+").");
    }

    private static boolean same(CallEndpoint a,CallEndpoint b) {
        return a!=null && b!=null && a.getEndpointType()==b.getEndpointType()
            && a.getIdentifier().equals(b.getIdentifier());
    }
    // Only run with exactly one connected HFP headset, verified as the Active by the caller.
    // Android may expose a generic label. The actual SCO and ports are checked independently.
    static CallEndpoint watchEndpoint(List<CallEndpoint> list) {
        CallEndpoint only=null;
        for(CallEndpoint e:list) if(e.getEndpointType()==CallEndpoint.TYPE_BLUETOOTH) {
            if(only!=null) return null;
            only=e;
        }
        if(only==null) return null;
        String name=String.valueOf(only.getEndpointName()).trim();
        return RouteTest.activeName(name) || name.equalsIgnoreCase("Bluetooth") ? only : null;
    }
    private void route() {
        if(!active || ended || !running.getAsBoolean()) return;
        int link=sample();
        if(link==DOWN || link==UNKNOWN) { linkLost(); return; }
        CallEndpoint candidate=watchEndpoint(endpoints);
        if(ready) {
            if(!same(candidate,chosen)) { finish("Watch endpoint changed in the available list."); return; }
            if(!same(current,chosen)) ready=false;
            if(observe(false,link)==RouteWindow.Step.STOP) {
                finish(window.started()?"Watch route lost during audio checks.":"Route lost before playback.");
            } else if(!ready && !window.hasSeenAudio()) {
                finish("Android left the watch before the voice channel opened.");
            }
            return;
        }
        if(selectedOnce && !same(candidate,chosen)) { finish("Watch endpoint disappeared."); return; }
        if(candidate==null) {
            int count=0;
            for(CallEndpoint e:endpoints) if(e.getEndpointType()==CallEndpoint.TYPE_BLUETOOTH) count++;
            stage=count==0?"waiting for a Bluetooth endpoint":"identifying the Active ("+count+" Bluetooth routes)";
            say.accept("Call active. Bluetooth endpoints: "+count+". Waiting for the Active 3.");
            return;
        }
        if(requested && !same(candidate,chosen)) { finish("Watch endpoint changed during setup."); return; }
        chosen=candidate;
        if(same(current,chosen)) {
            stage="waiting for Active 3 headset audio";
            say.accept("Telecom selected the watch. Waiting for audio...");
            trace("watch");
            selectedOnce=true;
            ready=true;
            observe(false,link);
        } else if(!requested && !selectedOnce) {
            if(!switchWindow) {
                stage="waiting for Android to select the watch";
                say.accept("Watch available. Waiting for automatic routing...");
                return;
            }
            trace("request");
            requested=true;
            stage="switching to the watch";
            say.accept("Requesting the watch call route...");
            try { control.requestCallEndpointChange(chosen,executor,new OutcomeReceiver<Void,CallException>() {
                @Override public void onResult(Void unused) { route(); }
                @Override public void onError(CallException e) {
                    // Automatic Bluetooth selection can race an explicit request.
                    if(!ended && !same(current,chosen)) fail("Watch route",e);
                }
            }); }
            catch(RuntimeException e) { fail("Watch route",e); }
        }
    }
    @Override public void onAvailableCallEndpointsChanged(List<CallEndpoint> list) {
        endpoints=new ArrayList<>(list); route();
    }
    @Override public void onCallEndpointChanged(CallEndpoint endpoint) {
        if(!ended && !same(current,endpoint)) {
            switch(endpoint.getEndpointType()) {
                case CallEndpoint.TYPE_BLUETOOTH: trace("BT"); break;
                case CallEndpoint.TYPE_EARPIECE: trace("earpiece"); break;
                case CallEndpoint.TYPE_SPEAKER: trace("speaker"); break;
                default: trace("other route");
            }
        }
        current=endpoint;
        route();
    }
    @Override public void onMuteStateChanged(boolean muted) { if(muted) finish("Telecom reports mute. Stopped."); }
    @Override public void onEvent(String event,Bundle extras) {}
    @Override public void onCallStreamingFailed(int reason) {}
    @Override public void onCallStreamingStarted(Consumer<Boolean> ack) { ack.accept(false); }
    @Override public void onAnswer(int type,Consumer<Boolean> ack) { ack.accept(false); }
    @Override public void onSetActive(Consumer<Boolean> ack) { ack.accept(!ended && running.getAsBoolean()); }
    @Override public void onSetInactive(Consumer<Boolean> ack) {
        ready=false;
        ack.accept(true);
        main.post(()->finish("Call suspended by Android."));
    }
    @Override public void onDisconnect(DisconnectCause cause,Consumer<Boolean> ack) {
        control=null;
        finish("Call ended by Android or the watch.");
        ack.accept(true);
    }

    private void finish(String reason) {
        if(!ended) {
            ended=true;
            sample();
            trace("end");
            main.removeCallbacks(enableSwitch);
            failure=reason;
            ready=false;
            main.removeCallbacks(watchdog);
        }
        // A late addCall success after cancellation must also be disconnected.
        if(control==null) { cleanup(); return; }
        if(closing) return;
        closing=true;
        disconnect(0);
    }
    private void disconnect(int attempt) {
        if(control==null) { cleanup(); return; }
        try {
            control.disconnect(new DisconnectCause(DisconnectCause.LOCAL),executor,
                new OutcomeReceiver<Void,CallException>() {
                    @Override public void onResult(Void unused) { control=null; cleanup(); }
                    @Override public void onError(CallException e) {
                        if(e.getCode()==CallException.CODE_CALL_IS_NOT_BEING_TRACKED) {
                            control=null; cleanup();
                        } else retry(attempt);
                    }
                });
        } catch(RuntimeException e) { retry(attempt); }
    }
    private void retry(int attempt) {
        if(attempt<2) main.postDelayed(()->disconnect(attempt+1),400);
        else closing=false; // Keep the notification's hang-up action usable.
    }
    private void cleanup() {
        if(owner==this) owner=null;
        if(service!=null) {
            CallService host=service;
            service=null;
            try { host.stopForeground(Service.STOP_FOREGROUND_REMOVE); }
            finally { host.stopSelf(); }
        }
        if(bound) { app.unregisterReceiver(hangup); bound=false; }
        released=true;
    }
}
