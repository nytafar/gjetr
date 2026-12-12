// The phone as Android's digital assistant (spec 03): Settings → Apps → Default apps → Digital
// assistant lists apps with a VoiceInteractionService whose metadata names a session service and a
// recognition service (the system refuses the entry without both). The session has no UI of its own:
// it starts MainActivity with the assist action, and MainActivity does what the setting says (call
// CoS, or just open). The call has to start from a visible activity anyway: a microphone foreground
// service can't be started from here.
package no.nyta.gjetrlive.phone.assist

import android.content.Context
import android.content.Intent
import android.os.Bundle
import android.service.voice.VoiceInteractionService
import android.service.voice.VoiceInteractionSession
import android.service.voice.VoiceInteractionSessionService
import android.speech.RecognitionService
import android.speech.SpeechRecognizer
import android.util.Log
import no.nyta.gjetrlive.phone.MainActivity

class GjetrVoiceInteractionService : VoiceInteractionService()

class GjetrSessionService : VoiceInteractionSessionService() {
    override fun onNewSession(args: Bundle?): VoiceInteractionSession = GjetrSession(this)
}

class GjetrSession(context: Context) : VoiceInteractionSession(context) {
    override fun onShow(args: Bundle?, showFlags: Int) {
        super.onShow(args, showFlags)
        try {
            startAssistantActivity(MainActivity.assist(context).addFlags(Intent.FLAG_ACTIVITY_NEW_TASK))
        } catch (e: Exception) {
            Log.w("GjetrAssist", "could not start the app", e)
        }
        hide()
    }
}

/** Required by the assistant entry; we don't offer speech recognition to other apps. */
class GjetrRecognitionService : RecognitionService() {
    override fun onStartListening(recognizerIntent: Intent?, listener: Callback?) {
        listener?.error(SpeechRecognizer.ERROR_RECOGNIZER_BUSY)
    }

    override fun onCancel(listener: Callback?) = Unit
    override fun onStopListening(listener: Callback?) = Unit
}
