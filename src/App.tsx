import React, { useState } from "react";

function App() {
  const [showExpanded, setShowExpanded] = useState(false);

  return (
    <div style={{ padding: "20px", fontFamily: "sans-serif" }}>
      <h1>INSANE-FX</h1>
      <p>Pinned Universal Visual Effects & Asset Panel</p>
      <button onClick={() => setShowExpanded(!showExpanded)}>
        {showExpanded ? "Shrink to Pinned Drawer" : "Expand to Browser"}
      </button>
      <hr />
      <div>
        <h2>Effect Categories</h2>
        <ul>
          <li>Blur & Focus</li>
          <li>Light & Glow</li>
          <li>Color Correction</li>
          <li>Distortion & Warp</li>
          <li>Glitch & Digital</li>
          <li>Stylize & Artistic</li>
          <li>Noise & Texture</li>
          <li>Transform & Motion</li>
          <li>Shadow & Outline</li>
          <li>Keying & Masking</li>
          <li>Time Based</li>
          <li>Generators & VFX</li>
        </ul>
      </div>
    </div>
  );
}

export default App;