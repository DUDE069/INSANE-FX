import React, { useState, useRef, useEffect } from "react";
import { EffectEntry } from "../catalog/index";
import { getNleMode, getOutputTier } from "../engine/nleAdapter";

// Tweak drawer styles - slide-up animation
const drawerBackground = "rgba(0, 0, 0, 0.7)";
const drawerWidth = 300;

const drawerClosedStyle = {
  transform: "translateY(-100%)",
  transition: "transform 0.3s ease",
};

const drawerOpenStyle = {
  transform: "translateY(0)",
  transition: "transform 0.3s ease",
  background: drawerBackground,
};

const sliderStyle: React.CSSProperties = {
  width: "100%",
  height: "8px",
  background: "#ddd",
  borderRadius: "4px",
  marginBottom: "12px",
  cursor: "pointer",
};

const sliderHandleStyle: React.CSSProperties = {
  width: "20px",
  height: "20px",
  background: "#0066ff",
  borderRadius: "50%",
  position: "relative",
  top: "-6px",
  cursor: "pointer",
  transition: "background 0.2s",
};

const sliderLabelStyle: React.CSSProperties = {
  marginBottom: "4px",
  fontSize: "13px",
  fontWeight: "500",
};

const sliderValueStyle: React.CSSProperties = {
  marginTop: "4px",
  textAlign: "right",
  fontSize: "12px",
  color: "#666",
};

const tipStyle: React.CSSProperties = {
  margin: "8px 0",
  fontSize: "12px",
  color: "#aaa",
  fontStyle: "italic",
};

const tierStyle: React.CSSProperties = {
  marginTop: "8px",
  fontSize: "11px",
  color: "#666",
  borderTop: "1px solid #ddd",
  paddingTop: "4px",
};

const dropzoneStyle: React.CSSProperties = {
  border: "2px dashed #888",
  borderRadius: "4px",
  padding: "16px",
  margin: "8px 0",
  color: "#888",
  textAlign: "center",
  minHeight: "80px",
  transition: "border-color 0.2s",
};

const dropzoneActiveStyle: React.CSSProperties = {
  border: "2px solid #0066ff",
  background: "rgba(0, 102, 255, 0.05)",
};

const presetButtonStyle: React.CSSProperties = {
  width: "100%",
  marginTop: "8px",
  padding: "8px",
  background: "#0066ff",
  color: "white",
  border: "none",
  borderRadius: "4px",
  fontSize: "13px",
  cursor: "pointer",
  transition: "background 0.2s",
};

const presetButtonHoverStyle: React.CSSProperties = {
  ...presetButtonStyle,
  background: "#0055cc",
};

export interface TweakDrawerProps {
  effect: EffectEntry;
  isExpanded: boolean;
  onClose: () => void;
  onSliderChange: (sliderName: string, value: number) => void;
  onPresetSave: (preset: Record<string, number>) => void;
  onDrop?: (file: File) => void;
}

export const TweakDrawer: React.FC<TweakDrawerProps> = ({
  effect,
  isExpanded,
  onClose,
  onSliderChange,
  onPresetSave,
  onDrop,
}) => {
  const [isOpen, setIsOpen] = useState(false);
  const [sliderValues, setSliderValues] = useState<Record<string, number>>({});
  const [draggingFile, setDraggingFile] = useState<File | null>(null);

  // Initialize slider values from effect parameters
  // Compute initial values once on mount
  useEffect(() => {
    if (effect.parametric_sliders) {
      const initial: Record<string, number> = {};
      effect.parametric_sliders.forEach((slider) => {
        initial[slider.name] = slider.default;
      });
      setSliderValues(initial);
    }
  }, [effect]);

  // Ensure sliderValues has at least default values
  useEffect(() => {
    if (effect.parametric_sliders && Object.keys(sliderValues).length === 0) {
      const initial: Record<string, number> = {};
      effect.parametric_sliders.forEach((slider) => {
        initial[slider.name] = slider.default;
      });
      setSliderValues(initial);
    }
  }, [effect.parametric_sliders]);

  // Track NLE mode for output tier display
  const nleMode = getNleMode();

  // Toggle drawer open/closed
  const toggleOpen = () => setIsOpen(!isOpen);

  // Handle slider input change
  const handleSliderChange = (
    e: React.ChangeEvent<HTMLInputElement>,
    sliderName: string
  ) => {
    const value = parseFloat(e.target.value);
    setSliderValues((prev) => ({ ...prev, [sliderName]: value }));
    onSliderChange(sliderName, value);
  };

  // Handle file drop
  const handleDrop = (e: React.DragEvent) => {
    e.preventDefault();
    setDraggingFile(null);

    const files = e.dataTransfer?.files;
    if (files && files.length > 0) {
      onDrop?.(files[0]);
    }
  };

  // Handle drag over
  const handleDragOver = (e: React.DragEvent) => {
    e.preventDefault();
  };

  // Close drawer
  const handleClose = () => {
    setIsOpen(false);
    onClose();
  };

  // Save custom preset
  const handleSavePreset = () => {
    onPresetSave(sliderValues);
  };

  if (!effect.parametric_sliders || effect.parametric_sliders.length === 0) {
    return null; // No sliders to display
  }

  return (
    <div
      ref={useRef<HTMLDivElement>(null)}
      style={{
        position: "fixed",
        bottom: isOpen ? "0" : "-300px",
        left: 0,
        right: 0,
        width: drawerWidth,
        maxHeight: "calc(100vh - 100px)",
        overflowY: "auto",
        zIndex: 1000,
        background: drawerBackground,
        boxShadow: "0 -4px 20px rgba(0, 0, 0, 0.5)",
        transition: "bottom 0.3s ease",
        ...isOpen ? drawerOpenStyle : drawerClosedStyle,
      }}
    >
      <div style={{ padding: "20px", color: "white" }}>
        <h3 style={{ margin: "0 0 12px 0", fontSize: "16px" }}>
          {effect.name} Tweaks
        </h3>

        {/* Close button */}
        <button
          onClick={handleClose}
          style={{
            position: "absolute",
            top: "10px",
            right: "10px",
            background: "transparent",
            border: "none",
            color: "#aaa",
            fontSize: "20px",
            cursor: "pointer",
          }}
        >
          ✕
        </button>

        {/* Slider parameters */}
        {effect.parametric_sliders.map((slider, sliderIdx) => (
          <div key={sliderIdx} style={{ marginBottom: "16px" }}>
            <div style={sliderLabelStyle}>{slider.name}</div>
            <input
              type="range"
              min={slider.min}
              max={slider.max}
              step={slider.step}
              value={sliderValues[slider.name] !== undefined ? sliderValues[slider.name] : slider.default}
              onChange={(e) => handleSliderChange(e, slider.name)}
              style={sliderStyle}
            />
            <div style={sliderValueStyle}>
              {sliderValues[slider.name] !== undefined
                ? sliderValues[slider.name].toFixed(1)
                : slider.default.toFixed(1)}
            </div>
          </div>
        ))}

        {/* NLE usage tip */}
        {effect.nle_usage && (
          <div style={tipStyle}>
            <strong>NLE Tip:</strong> {effect.nle_usage}
          </div>
        )}

        {/* Output tier info */}
        <div style={tierStyle}>
          Output tier: {getOutputTier(effect.delivery_tier, nleMode)}
        </div>

        {/* Dropzone for Clip/Audio */}
        <div
          style={{
            ...dropzoneStyle,
            borderColor:
              draggingFile !== null ? "#0066ff" : "#888",
          }}
          onDragOver={handleDragOver}
          onDragLeave={handleDragOver}
          onDrop={handleDrop}
        >
          {draggingFile !== null ? (
            <div>
              <span>Dragging: {draggingFile.name}</span>
            </div>
          ) : (
            <>
              <span>Clip/Audio dropzone</span>
              <br />
              <span>(supports image, audio files)</span>
            </>
          )}
        </div>

        {/* Save Custom Preset button */}
        <button
          onClick={handleSavePreset}
          style={presetButtonStyle}
        >
          Save Custom Preset
        </button>
      </div>
    </div>
  );
};