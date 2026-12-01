"use client";

import { useRef, useState } from "react";

/** The glasses HUD recording, looping silently until the viewer asks for the voice. */
export default function HeroVideo() {
  const ref = useRef<HTMLVideoElement>(null);
  const [sound, setSound] = useState(false);
  const toggle = () => {
    const v = ref.current;
    if (!v) return;
    const next = !sound;
    v.muted = !next;
    if (next) { v.currentTime = 0; void v.play(); }
    setSound(next);
  };
  return (
    <figure className="glasses-frame relative mx-auto w-full max-w-[360px]">
      <div className="relative overflow-hidden rounded-[2rem] border border-white/15 bg-black shadow-[0_30px_80px_-20px_rgba(0,0,0,.7),0_0_0_10px_rgba(255,255,255,.04)]">
        <video ref={ref} src="/samples/glasses-hud-demo.mp4" poster="/samples/glasses-hud-poster.jpg" autoPlay muted loop playsInline
          className="aspect-[3/4] w-full object-cover" aria-label="Recording from Meta glasses: Baseera guides the wearer down a corridor to Room 215, pins a hologram over the room number and warns about chairs in the way." />
        <button onClick={toggle} aria-pressed={sound}
          className="absolute right-3 top-14 rounded-full bg-black/55 px-3 py-1.5 text-xs font-bold text-white backdrop-blur hover:bg-black/75">
          {sound ? "Mute voice" : "Hear the voice"}
        </button>
      </div>
      <figcaption className="mt-3 text-center text-sm text-limestone/70">Real Meta glasses footage, recorded on campus.</figcaption>
    </figure>
  );
}
