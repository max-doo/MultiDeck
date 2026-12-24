interface ToggleSwitchProps {
  checked: boolean
  onChange: (checked: boolean) => void
  ariaLabel: string
  disabled?: boolean
  className?: string
}

export function ToggleSwitch({
  checked,
  onChange,
  ariaLabel,
  disabled = false,
  className = ''
}: ToggleSwitchProps): JSX.Element {
  return (
    <label className={`relative inline-flex shrink-0 cursor-pointer items-center ${disabled ? 'cursor-not-allowed' : ''} ${className}`}>
      <input
        type="checkbox"
        aria-label={ariaLabel}
        checked={checked}
        disabled={disabled}
        onChange={(event) => onChange(event.target.checked)}
        className="peer sr-only"
      />
      <div className="h-5 w-9 rounded-full bg-surface-active transition-all after:absolute after:left-0.5 after:top-0.5 after:h-4 after:w-4 after:rounded-full after:border after:border-border-strong after:bg-on-fill after:transition-all after:content-[''] peer-checked:bg-primary-fill peer-checked:after:translate-x-full peer-checked:after:border-on-fill peer-disabled:opacity-50" />
    </label>
  )
}
