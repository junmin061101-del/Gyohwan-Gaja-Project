package com.gyohwangaja.app;

import android.Manifest;
import android.content.Intent;
import android.os.Bundle;
import android.speech.RecognitionListener;
import android.speech.RecognizerIntent;
import android.speech.SpeechRecognizer;
import com.getcapacitor.JSObject;
import com.getcapacitor.PermissionState;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.CapacitorPlugin;
import com.getcapacitor.annotation.Permission;
import com.getcapacitor.annotation.PermissionCallback;
import java.util.ArrayList;

/** Voice input for the AI counselor: Android's speech recognizer turns speech into text while the student talks.
 *  JS: Capacitor.Plugins.VoiceInput.start({language:'ko-KR'}) · stop() · events 'partial' {text, final} and 'end' */
@CapacitorPlugin(name = "VoiceInput", permissions = { @Permission(strings = { Manifest.permission.RECORD_AUDIO }, alias = "microphone") })
public class VoiceInputPlugin extends Plugin {
    private SpeechRecognizer recognizer;

    @PluginMethod
    public void start(PluginCall call) {
        if (getPermissionState("microphone") != PermissionState.GRANTED) { requestPermissionForAlias("microphone", call, "micAllowed"); return; }
        begin(call);
    }

    @PermissionCallback
    private void micAllowed(PluginCall call) {
        if (getPermissionState("microphone") == PermissionState.GRANTED) begin(call); else call.reject("Microphone is not allowed", "denied");
    }

    private void begin(PluginCall call) {
        if (!SpeechRecognizer.isRecognitionAvailable(getContext())) { call.reject("Speech recognition is not available", "unavailable"); return; }
        String language = call.getString("language", "ko-KR");
        getActivity().runOnUiThread(() -> {
            if (recognizer != null) recognizer.destroy();
            recognizer = SpeechRecognizer.createSpeechRecognizer(getContext());
            recognizer.setRecognitionListener(new RecognitionListener() {
                @Override public void onReadyForSpeech(Bundle b) {}
                @Override public void onBeginningOfSpeech() {}
                @Override public void onRmsChanged(float v) {}
                @Override public void onBufferReceived(byte[] bytes) {}
                @Override public void onEndOfSpeech() {}
                @Override public void onEvent(int i, Bundle b) {}
                @Override public void onPartialResults(Bundle b) { emit(b, false); }
                @Override public void onResults(Bundle b) { emit(b, true); done(); }
                @Override public void onError(int error) { JSObject o = new JSObject(); o.put("error", error); notifyListeners("end", o); done(); }
            });
            Intent intent = new Intent(RecognizerIntent.ACTION_RECOGNIZE_SPEECH);
            intent.putExtra(RecognizerIntent.EXTRA_LANGUAGE_MODEL, RecognizerIntent.LANGUAGE_MODEL_FREE_FORM);
            intent.putExtra(RecognizerIntent.EXTRA_LANGUAGE, language);
            intent.putExtra(RecognizerIntent.EXTRA_PARTIAL_RESULTS, true);
            recognizer.startListening(intent);
            call.resolve();
        });
    }

    private void emit(Bundle b, boolean isFinal) {
        ArrayList<String> list = b.getStringArrayList(SpeechRecognizer.RESULTS_RECOGNITION);
        if (list == null || list.isEmpty()) return;
        JSObject o = new JSObject();
        o.put("text", list.get(0));
        o.put("final", isFinal);
        notifyListeners("partial", o);
        if (isFinal) notifyListeners("end", new JSObject());
    }

    private void done() {
        getActivity().runOnUiThread(() -> { if (recognizer != null) { recognizer.destroy(); recognizer = null; } });
    }

    @PluginMethod
    public void stop(PluginCall call) {
        getActivity().runOnUiThread(() -> { if (recognizer != null) recognizer.stopListening(); });
        call.resolve();
    }
}
