package com.gyohwangaja.app;

import android.os.Bundle;
import com.getcapacitor.BridgeActivity;

public class MainActivity extends BridgeActivity {
    @Override
    public void onCreate(Bundle savedInstanceState) {
        registerPlugin(VoiceInputPlugin.class);  // the app's own voice input for the AI counselor
        super.onCreate(savedInstanceState);
    }
}
