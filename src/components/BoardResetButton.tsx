export function BoardResetButton({ disabled, onReset }: { disabled: boolean; onReset: () => void }) {
  return <button type="button" aria-label="复位视角" title="复位视角" disabled={disabled}
    onPointerUp={event => {
      // Touch browsers can suppress the compatibility click after a pan.
      if (event.pointerType === "touch" && event.isPrimary &&
          event.currentTarget.contains(document.elementFromPoint(event.clientX, event.clientY))) onReset();
    }}
    onClick={onReset}>全图</button>;
}
