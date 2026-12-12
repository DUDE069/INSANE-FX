import React, { useState } from "react";
import { EffectEntry, ALL_EFFECTS, CATEGORIES } from "./catalog/index";
import { EffectCard } from "./components/EffectCard";
import { SearchFilterBar } from "./components/SearchFilterBar";
import { EffectGrid } from "./components/EffectGrid";
import { TweakDrawer } from "./components/TweakDrawer";
import { setNleMode, getNleMode } from "./engine/nleAdapter";

// App styles
const appStyle = {
  minHeight: "100vh",
  fontFamily: "'Segoe UI', Tahoma, Arial, sans-serif",
  background: "#f0f2f5",
};

const panelStyle = {
  left: 0,
  top: 0,
  bottom: 0,
  width: "370px",
  background: "white",
  boxShadow: "2px 0 10px rgba(0,0,0,0.1)",
  transition: "width 0.3s ease",
  zIndex: 100,
  display: "flex",
};

const expandedPanelStyle = {
  width: "860px",
};

const headerStyle = {
  padding: "20px",
  borderBottom: "1px solid #eee",
  display: "flex",
  justifyContent: "space-between",
  alignItems: "center",
};

const titleStyle = {
  fontSize: "18px",
  fontWeight: "600",
  color: "#333",
};

const modeToggleStyle = {
  background: "none",
  border: "none",
  color: "#666",
  fontSize: "14px",
  cursor: "pointer",
  padding: "4px 8px",
};

const contentStyle = {
  flex: "1",
  overflowY: "auto",
  padding: "16px",
};

const gridStyle = {
  display: "grid",
  gap: "16px",
};

export const App: React.FC = () => {
  const [showExpanded, setShowExpanded] = useState(false);
  const [nleMode, setNleModeState] = useState<"Universal" | "FilmCraft" | "Premiere">(
    "Universal"
  );

  // Get effects for current mode and view
  const allEffects = Object.values(ALL_EFFECTS);

  // Category filter state
  const [selectedCategory, setSelectedCategory] = useState<string | null>(null);
  const [searchQuery, setSearchQuery] = useState("");

  // Tweak drawer state
  const [tweakEffect, setTweakEffect] = useState<EffectEntry | null>(null);
  const [tweakOpen, setTweakOpen] = useState(false);

  // Favorite state
  const [favorites, setFavorites] = useState<Set<string>>(new Set());

  // Search handler
  const handleSearchChange = (query: string) => {
    setSearchQuery(query);
  };

  // Category select handler
  const handleCategorySelect = (category: string) => {
    setSelectedCategory(category);
  };

  // Tab select handler
  const handleTabSelect = (tab: string) => {
    // Handle Fav/Recent/Custom/SFX tabs
    console.log("Tab selected:", tab);
  };

  // Card click handler
  const handleCardClick = (effect: EffectEntry) => {
    setTweakEffect(effect);
    setTweakOpen(true);
  };

  // Favorite toggle
  const handleToggleFavorite = (id: string) => {
    setFavorites((prev) => {
      const next = new Set(prev);
      if (next.has(id)) {
        next.delete(id);
      } else {
        next.add(id);
      }
      return next;
    });
  };

  // Tweak drawer close
  const handleTweakClose = () => {
    setTweakOpen(false);
    setTweakEffect(null);
  };

  // Tweak slider change
  const handleSliderChange = (sliderName: string, value: number) => {
    // Update the effect's slider values locally
    console.log(`Slider changed: ${sliderName} = ${value}`);
  };

  // Preset save
  const handlePresetSave = (preset: Record<string, number>) => {
    console.log("Preset saved:", preset);
    // Save to localStorage or send to Tauri
  };

  // Drag start for drag-out
  const handleDragStart = (effect: EffectEntry, event: React.DragEvent) => {
    // Initialize Tauri drag
    const dragData = {
      id: effect.id,
      name: effect.name,
      category: effect.category,
    };

    // Set drag image and data for OLE drag-out
    event.dataTransfer.effectAllowed = "copy";
    event.dataTransfer.setData("text/plain", JSON.stringify(dragData));
    event.dataTransfer.setData("text/html", effect.name);

    // Set drag image (create a temporary element)
    const dragImage = document.createElement("div");
    dragImage.style.position = "absolute";
    dragImage.style.left = "-9999px";
    dragImage.style.width = "32px";
    dragImage.style.height = "32px";
    dragImage.style.backgroundImage = `url('/icons/${effect.id}.png')`;
    dragImage.style.backgroundSize = "contain";
    event.dataTransfer.setDragImage(dragImage, 16, 16);
  };

  // Get category name display for NLE mode
  const getCategoryDisplay = (category: string) => {
    return getNleMode() === "FilmCraft"
      ? /* filmCraftMappings[category] || */ category
      : getNleMode() === "Premiere"
      ? /* premiereMappings[category] || */ category
      : category;
  };

  return (
    <div style={appStyle}>
      {/* Always-on-top pinned window */}
      <div
        style={{
          ...panelStyle,
          ...(showExpanded ? expandedPanelStyle : {}),
        }}
      >
        <div style={headerStyle}>
          <span style={titleStyle}>INSANE-FX</span>
          <button
            onClick={() => setShowExpanded(!showExpanded)}
            style={modeToggleStyle}
          >
            {showExpanded ? "◀ Shrink" : "▶ Expand"}
          </button>
        </div>

        {/* NLE Mode Switcher */}
        <div style={{ padding: "8px 16px", borderBottom: "1px solid #eee" }}>
          <div style={{ fontSize: "12px", color: "#666", marginBottom: "6px" }}>
            NLE Mode:
          </div>
          <div style={{ display: "flex", gap: "8px" }}>
            <button
              onClick={() => setNleModeState("Universal")}
              style={{
                padding: "4px 8px",
                border: "1px solid",
                borderColor:
                  nleMode === "Universal" ? "#0066ff" : "#ddd",
                background: nleMode === "Universal" ? "#e6f7ff" : "white",
                cursor: "pointer",
                fontSize: "12px",
              }}
            >
              Universal
            </button>
            <button
              onClick={() => setNleModeState("FilmCraft")}
              style={{
                padding: "4px 8px",
                border: "1px solid",
                borderColor:
                  nleMode === "FilmCraft" ? "#0066ff" : "#ddd",
                background: nleMode === "FilmCraft" ? "#e6f7ff" : "white",
                cursor: "pointer",
                fontSize: "12px",
              }}
            >
              FilmCraft
            </button>
            <button
              onClick={() => setNleModeState("Premiere")}
              style={{
                padding: "4px 8px",
                border: "1px solid",
                borderColor:
                  nleMode === "Premiere" ? "#0066ff" : "#ddd",
                background: nleMode === "Premiere" ? "#e6f7ff" : "white",
                cursor: "pointer",
                fontSize: "12px",
              }}
            >
              Premiere
            </button>
          </div>
        </div>

        {/* Search and Filter Bar */}
        <SearchFilterBar
          onSearchChange={setSearchQuery}
          onCategorySelect={handleCategorySelect}
          onTabSelect={handleTabSelect}
          initialTab="all"
        />

        {/* Effect Grid */}
        <EffectGrid
          effects={allEffects}
          onCardClick={handleCardClick}
          onDragStart={handleDragStart}
          columnCount={showExpanded ? 4 : 2}
        />

        {/* Tweak Drawer - slide up from bottom */}
        <TweakDrawer
          effect={tweakEffect}
          isExpanded={showExpanded}
          onClose={handleTweakClose}
          onSliderChange={handleSliderChange}
          onPresetSave={handlePresetSave}
          onDrop={(file) => {
            console.log("File dropped:", file);
          }}
        />
      </div>
    </div>
  );
};

export default App;