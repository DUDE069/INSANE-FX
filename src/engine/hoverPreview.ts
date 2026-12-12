/** Zero-heat hover preview engine for INSANE-FX
 * 
 * Provides single-card activation only, 24-30 fps cap,
 * and shared micro-previewer functionality.
 */

// Active preview card ID (single activation only)
let activeCardId: string | null = null;

// Preview element reference
let previewElement: HTMLDivElement | null = null;

// Animation frame timer for fps capping
let animationFrameId: number | null = null;

// Frame counter for fps measurement
let frameCount = 0;
let lastFpsCheck = Date.now();

/**
 * Activate preview for a specific effect card
 * @param cardId The effect card ID to preview
 * @param previewElem The preview container element
 */
export function activatePreview(cardId: string, previewElem: HTMLDivElement): void {
  // Single activation only - deactivate any existing preview
  if (activeCardId && activeCardId !== cardId) {
    deactivatePreview();
  }

  activeCardId = cardId;
  previewElement = previewElem;

  // Start the preview loop with fps cap
  startPreviewLoop();
}

/**
 * Deactivate the current preview
 */
export function deactivatePreview(): void {
  if (animationFrameId !== null) {
    cancelAnimationFrame(animationFrameId);
    animationFrameId = null;
  }

  activeCardId = null;
  previewElement = null;
  frameCount = 0;
}

/**
 * Start the preview animation loop with 24-30 fps cap
 */
function startPreviewLoop(): void {
  let lastTime = 0;

  function tick(time: number): void {
    const delta = time - lastTime;

    // 30 fps cap = ~33ms per frame
    if (delta > 33) {
      // Update preview
      updatePreview(activeCardId || "", {}, delta);

      frameCount++;
      lastTime = time;

      // Log fps every second
      const now = Date.now();
      if (now - lastFpsCheck >= 1000) {
        // fps calculation could be logged here
        lastFpsCheck = now;
      }
    }

    animationFrameId = requestAnimationFrame(tick);
  }

  animationFrameId = requestAnimationFrame(tick);
}

/**
 * Update the preview visuals based on effect parameters
 * @param effectId The effect ID
 * @param params The effect parameter values
 * @param delta Time delta in ms
 */
export function updatePreview(
  effectId: string,
  params: Record<string, number>,
  delta: number
): void {
  if (!previewElement) return;

  // Apply effect visual updates to the preview
  // This will be overridden by component-specific implementations
  if (previewElement) {
    previewElement.style.opacity = "0.8";
    previewElement.style.transform = "scale(1)";
  }
}

/**
 * Set the preview element reference
 * @param elem The preview container element
 */
export function setPreviewElement(elem: HTMLDivElement): void {
  previewElement = elem;
}

/**
 * Get the currently active card ID
 * @returns The active card ID or null
 */
export function getActiveCardId(): string | null {
  return activeCardId;
}

/**
 * Check if a preview is currently active
 * @returns Boolean indicating if a preview is active
 */
export function isPreviewActive(): boolean {
  return activeCardId !== null;
}