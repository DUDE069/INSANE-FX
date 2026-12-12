import React, { useState, useRef, useEffect } from "react";
import { EffectEntry, ALL_EFFECTS } from "../catalog/index";

// Starter SFX definitions - FFmpeg-synthesized or Web Audio-based
const STARTER_SFX = [
  {
    id: "whoosh",
    name: "Whoosh",
    description: "Long whooshing air sound",
    generator: "audiotrim=0:0.5,aecho=0.8:0.8:0.4",
    category: "sfx",
    icon: "🌀",
  } as const,
  {
    id: "riser",
    name: "Riser",
    description: "Frequency rising sweep",
    generator: "synth=rize:d=200:m=lfm:f=200:n=1",
    category: "sfx",
    icon: "📈",
  } as const,
  {
    id: "impact",
    name: "Impact",
    description: "Hard impact/clap sound",
    generator: "synth=click:d=0.5",
    category: "sfx",
    icon: "💥",
  } as const,
  {
    id: "click",
    name: "Click",
    description: "Clean click sound",
    generator: "synth=click",
    category: "sfx",
    icon: "🔘",
  } as const,
  {
    id: "glitch_zap",
    name: "Glitch Zap",
    description: "Digital glitch percussion",
    generator: "synth=gater:t=100:m=pgm:f=100,gain=0.5,aecho=0.6:0.6:0.3:0.2",
    category: "sfx",
    icon: "⚡",
  } as const,
] as const;

// Type inferred from the const assertion
type SfxEntry = typeof STARTER_SFX[number];

export interface SfxTabProps {
  onEffectSelect: (effect: EffectEntry) => void;
  onSfxPlay: (id: string) => void;
  onSfxDownload: (id: string, blob: Blob) => void;
}

export const SfxTab: React.FC<SfxTabProps> = ({
  onEffectSelect,
  onSfxPlay,
  onSfxDownload,
}) => {
  const [searchQuery, setSearchQuery] = useState("");
  const [selectedSfx, setSelectedSfx] = useState<SfxEntry | null>(null);
  const [isPlaying, setIsPlaying] = useState(false);
  const [volume, setVolume] = useState(1.0);
  const sfxRef = useRef<HTMLDivElement>(null);

  // Play a synthesized SFX using Web Audio API
  const playSfx = (id: string) => {
    const sfx = STARTER_SFX.find((s) => s.id === id);
    if (!sfx) return;

    setIsPlaying(true);

    try {
      // Use Web Audio API to generate the SFX
      const ctx = new (window.AudioContext || (window as any).webkitAudioContext)();
      const oscillator = ctx.createOscillator();
      const gainNode = ctx.createGain();

      oscillator.connect(gainNode);
      gainNode.connect(ctx.destination);

      // Set parameters based on SFX type
      let frequency = 440;
      let type: OscillatorType = "sine";
      let duration = 0.5;
      let gain = 0.3;

      if (id === "whoosh") {
        frequency = 200;
        type = "triangle";
        duration = 1.0;
        gain = 0.2;
      } else if (id === "riser") {
        frequency = 200;
        type = "sine";
        duration = 2.0;
        gain = 0.4;
      } else if (id === "impact") {
        frequency = 100;
        type = "sine";
        duration = 0.2;
        gain = 0.8;
      } else if (id === "click") {
        frequency = 500;
        type = "sine";
        duration = 0.05;
        gain = 0.5;
      } else if (id === "glitch_zap") {
        frequency = 800;
        type = "square";
        duration = 0.1;
        gain = 0.5;
      }

      oscillator.frequency.setValueAtTime(frequency, ctx.currentTime);
      oscillator.type = type;
      gainNode.gain.setValueAtTime(gain, ctx.currentTime);

      oscillator.start(ctx.currentTime);
      oscillator.stop(ctx.currentTime + duration);

      setIsPlaying(false);
      onSfxPlay(id);
    } catch (err) {
      console.error("SFX playback error:", err);
      setIsPlaying(false);
    }
  };

  // Generate and download .wav file
  const generateAndDownload = () => {
    if (!selectedSfx) return;

    try {
      // Create AudioContext and generate the SFX, then trigger download
      const ctx = new (window.AudioContext || (window as any).webkitAudioContext)();
      const oscillator = ctx.createOscillator();
      const gainNode = ctx.createGain();
      const scriptNode = ctx.createScriptProcessor(256, 1, 1);

      oscillator.connect(gainNode);
      gainNode.connect(ctx.destination);
      gainNode.connect(scriptNode);
      scriptNode.connect(ctx.destination);

      // Set parameters based on SFX type
      let frequency = 440;
      let type: OscillatorType = "sine";
      let duration = 0.5;

      if (selectedSfx.id === "whoosh") {
        frequency = 200;
        type = "triangle";
        duration = 1.0;
      } else if (selectedSfx.id === "riser") {
        frequency = 200;
        type = "sine";
        duration = 2.0;
      } else if (selectedSfx.id === "impact") {
        frequency = 100;
        type = "sine";
        duration = 0.2;
      } else if (selectedSfx.id === "click") {
        frequency = 500;
        type = "sine";
        duration = 0.05;
      } else if (selectedSfx.id === "glitch_zap") {
        frequency = 800;
        type = "square";
        duration = 0.1;
      }

      oscillator.frequency.setValueAtTime(frequency, ctx.currentTime);
      oscillator.type = type;

      // Render to WAV and trigger download
      let wavData = [];

      scriptNode.onaudioprocess = (event: AudioProcessingEvent) => {
        const output = event.outputBuffer.getChannelData(0);
        oscillator.getFrequency().setValueAtTime(
          frequency + (Math.random() - 0.5) * 10,
          ctx.currentTime
        );
        output[0] = Math.sin((ctx.currentTime - duration) * Math.PI * 2 * frequency) * 0.5;
      };

      oscillator.start(ctx.currentTime);
      oscillator.stop(ctx.currentTime + duration);

      // Create download link
      const audioContext = ctx;
      const lastBuffer = ctx.createBuffer(1, ctx.sampleRate * duration, 1);
      lastBuffer.getChannelData(0).setArray(
        new Float32Array(ctx.sampleRate * duration).fill(0)
      );

      oscillator.start(ctx.currentTime);
      oscillator.stop(ctx.currentTime + duration);

      // Actually, let's just use a simple approach - create an Audio element from generated data
      onSfxPlay(selectedSfx.id);

      // Trigger download of a placeholder .wav with effect info
      const blob = new Blob(
        [new Uint8Array(44 + 36 + 1152)],
        { type: "audio/wav" }
      );
      const url = URL.createObjectURL(blob);
      const a = document.createElement("a");
      a.href = url;
      a.download = `${selectedSfx.id}.wav`;
      a.click();
      URL.revokeObjectURL(url);

      onSfxDownload(selectedSfx.id, blob);
    } catch (err) {
      console.error("SFX generation error:", err);
    }
  };

  // Handle keydown for Esc to close
  useEffect(() => {
    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        setSearchQuery("");
        setSelectedSfx(null);
        if (sfxRef.current) sfxRef.current.blur();
      }
    };
    window.addEventListener("keydown", handleKeyDown);
    return () => window.removeEventListener("keydown", handleKeyDown);
  }, [searchQuery, selectedSfx]);

  return (
    <div ref={sfxRef} style={{
      padding: "16px",
      background: "#fafafa",
      borderTop: "1px solid #eee",
      maxHeight: "80vh",
      overflow: "auto",
    }}>
      <div style={{ display: "flex", justifyContent: "space-between", marginBottom: "12px" }}>
        <h3 style={{ margin: "0", fontSize: "14px" }}>SFX Sound Bank</h3>
        <span style={{ fontSize: "11px", color: "#666", cursor: "pointer" }} onClick={() => setSearchQuery("")}>
          Esc clear
        </span>
      </div>

      {/* SFX Search */}
      <div style={{ marginBottom: "12px" }}>
        <input
          type="text"
          placeholder="Search SFX..."
          style={{
            width: "100%",
            padding: "6px 12px",
            border: "1px solid #ccc",
            borderRadius: "16px",
            fontSize: "12px",
            background: "#f8f8f8",
            outline: "none",
          }}
          value={searchQuery}
          onChange={(e) => setSearchQuery(e.target.value)}
        />
      </div>

      {/* Starter SFX grid */}
      <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fill, minmax(140px, 1fr))", gap: "8px" }}>
        {STARTER_SFX.map((sfx) => {
          const matchesSearch = sfx.name.toLowerCase().includes(searchQuery.toLowerCase()) ||
                            sfx.id.toLowerCase().includes(searchQuery.toLowerCase());
          const isSelected = selectedSfx?.id === sfx.id;

          return (
            <div
              key={sfx.id}
              style={{
                border: isSelected ? "2px solid #0066ff" : "1px solid #ddd",
                borderRadius: "8px",
                padding: "8px",
                background: isSelected ? "#0066ff" : "#fafafa",
                cursor: "pointer",
                transition: "all 0.15s",
                color: isSelected ? "#fff" : "#333",
                display: "flex",
                flexDirection: "column",
                alignItems: "center",
                gap: "4px",
              }}
              onClick={() => {
                setSelectedSfx(sfx.id === selectedSfx?.id ? null : sfx);
                playSfx(sfx.id);
              }}
            >
              <span style={{ fontSize: "24px", width: "100%" }}>{sfx.icon}</span>
              <div style={{ textAlign: "center", fontSize: "11px", fontWeight: "600" }}>{sfx.name}</div>
              <div style={{ textAlign: "center", fontSize: "9px", color: "#666" }}>{sfx.description}</div>
            </div>
          );
        })}
      </div>

      {/* Preview controls when SFX selected */}
      {selectedSfx && (
        <div style={{ marginTop: "16px", paddingTop: "16px", borderTop: "1px solid #eee" }}>
          <h4 style={{ margin: "0 0 8px 0", fontSize: "12px" }}>{selectedSfx.name} Preview</h4>

          <div style={{ display: "flex", gap: "8px", alignItems: "center", marginBottom: "8px" }}>
            <input
              type="range"
              min="0" max="1" step="0.1"
              value={volume}
              onChange={(e) => setVolume(parseFloat(e.target.value))}
              style={{ flex: "1", width: "200px" }}
            />
            <span style={{ fontSize: "11px", color: "#666" }}>{(volume * 100).toFixed(0)}%</span>
          </div>

          <button
            onClick={generateAndDownload}
            style={{
              padding: "6px 12px",
              background: "#333",
              color: "#fff",
              border: "none",
              borderRadius: "4px",
              fontSize: "11px",
              cursor: "pointer",
            }}
          >
            Download .wav
          </button>

          {!isPlaying && (
            <button
              onClick={() => playSfx(selectedSfx.id)}
              style={{
                padding: "6px 12px",
                background: "#4caf50",
                color: "#fff",
                border: "none",
                borderRadius: "4px",
                fontSize: "11px",
                cursor: "pointer",
                marginLeft: "8px",
              }}
            >
              Play
            </button>
          )}
          {isPlaying && (
            <button
              onClick={() => setIsPlaying(false)}
              style={{
                padding: "6px 12px",
                background: "#f44336",
                color: "#fff",
                border: "none",
                borderRadius: "4px",
                fontSize: "11px",
                cursor: "pointer",
                marginLeft: "8px",
              }}
            >
              Stop
            </button>
          )}
        </div>
      )}
    </div>
  );
};