/** Exposes AlphaTab's SVG paint colors to CSS for perceptual lightness inversion. */
export function invertNotation(host: HTMLElement, enabled: boolean) {
  const processed = new WeakSet<SVGSVGElement>();
  const selector = "svg.at-surface-svg";

  function prepare(svg: SVGSVGElement) {
    if (processed.has(svg)) return;
    processed.add(svg);
    for (const shape of svg.querySelectorAll<SVGElement>("[fill], [stroke], path, rect, text")) {
      // AlphaTab omits the fill attribute for black, except on paths with an inline fill of none.
      const fill = shape.getAttribute("fill") ?? "#000";
      const stroke = shape.getAttribute("stroke");
      if (fill !== "none" && fill !== "transparent") shape.style.setProperty("--original-fill", fill);
      if (stroke && stroke !== "none" && stroke !== "transparent") shape.style.setProperty("--original-stroke", stroke);
    }
  }

  const observer = new MutationObserver((records) => {
    for (const { addedNodes } of records) {
      for (const node of addedNodes) {
        if (!(node instanceof Element)) continue;
        if (node instanceof SVGSVGElement && node.matches(selector)) prepare(node);
        else node.querySelectorAll<SVGSVGElement>(selector).forEach(prepare);
      }
    }
  });

  function update(inverted: boolean) {
    observer.disconnect();
    if (!inverted) return;
    host.querySelectorAll<SVGSVGElement>(selector).forEach(prepare);
    observer.observe(host, { childList: true, subtree: true });
  }

  update(enabled);
  return { update, destroy: () => observer.disconnect() };
}
