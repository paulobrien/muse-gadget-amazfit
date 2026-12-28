package com.paulobrien.muse.audiotest;

import static com.paulobrien.muse.audiotest.RouteWindow.Step.*;

public class RouteWindowTest {
    private static void expect(RouteWindow.Step actual,RouteWindow.Step expected) {
        if(actual!=expected) throw new AssertionError("Expected "+expected+" got "+actual);
    }
    public static void main(String[] args) {
        RouteWindow w=new RouteWindow();
        expect(w.observe(3100,true,false,false),WAIT);
        expect(w.observe(3300,true,true,true),SETTLING);
        expect(w.observe(3400,false,false,false),LOST);
        expect(w.observe(6399,false,false,true),WAIT);
        expect(w.observe(6400,false,false,true),STOP);
        expect(w.observe(6500,true,true,true),STOP);
        if(w.started()) throw new AssertionError("Audio started after route loss");

        w=new RouteWindow();
        expect(w.observe(0,true,true,true),SETTLING);
        expect(w.observe(1900,false,true,false),LOST);
        expect(w.observe(1920,true,true,false),SETTLING);
        expect(w.observe(3919,true,true,true),WAIT);
        expect(w.observe(3920,true,true,false),WAIT);
        expect(w.observe(3921,true,true,true),START);
        expect(w.observe(4000,true,true,true),WAIT);
        expect(w.observe(4050,false,true,false),STOP);
        expect(w.observe(6000,true,true,true),STOP);

        w=new RouteWindow();
        expect(w.observe(0,false,true,true),WAIT);
        expect(w.observe(50,true,true,false),SETTLING);
        expect(w.observe(2050,true,true,true),START);
        expect(w.observe(2060,true,false,false),STOP);

        w=new RouteWindow();
        expect(w.observe(3000,true,true,true),SETTLING);
        expect(w.observe(3090,true,false,true),LOST);
        expect(w.observe(6090,true,true,true),STOP);
        System.out.println("Passed stable, lost, restored, timed out and interrupted route checks.");
    }
}
