using System;
using System.Collections.Generic;
using System.IO;
using System.Linq;
using System.Speech.Synthesis;
using System.Text;
using System.Web.Script.Serialization;

// Produces audio and word offsets for the same installed Windows voice.
// No microphone, speaker device, shell interpolation or temporary audio files.
class VoiceAudio {
    static int Main() {
        try {
            Console.InputEncoding = new UTF8Encoding(false);
            Console.OutputEncoding = new UTF8Encoding(false);
            string text = Console.In.ReadToEnd();
            using (var synth = new SpeechSynthesizer())
            using (var stream = new MemoryStream()) {
                var voice = synth.GetInstalledVoices().Where(v => v.Enabled)
                    .Select(v => v.VoiceInfo).FirstOrDefault(v => v.Gender == VoiceGender.Female);
                if (voice == null) throw new Exception("Install a female Windows desktop speech voice to use voice conversations.");
                synth.SelectVoice(voice.Name);
                var marks = new List<object>();
                synth.SpeakProgress += (sender, e) => marks.Add(new { ms = e.AudioPosition.TotalMilliseconds, end = e.CharacterPosition + e.CharacterCount });
                synth.SetOutputToWaveStream(stream);
                synth.Speak(text);
                synth.SetOutputToNull();
                var json = new JavaScriptSerializer { MaxJsonLength = int.MaxValue };
                Console.Write(json.Serialize(new { audio = Convert.ToBase64String(stream.ToArray()), marks, voice = voice.Name }));
            }
            return 0;
        } catch (Exception e) { Console.Error.Write(e.GetBaseException().Message); return 1; }
    }
}
