/**
 * SelfImpulse - token meter adapter.
 *
 * Wraps the selfimpulse-ui v2 `TokenMeter` with the app's flat prop names. The meter is
 * a read-only budget display: the caller passes only real used/total counts,
 * never a derived placeholder. Any unknown capacity is the caller's decision
 * (render nothing rather than a fake ceiling).
 */
import { TokenMeter } from "@renderer/selfimpulse-ui/components/ui/token-meter";
import { SiScope } from "./scope";

export interface SiTokenMeterProps {
  used?: number;
  total: number;
  label?: string;
  pricePerMillion?: number;
  className?: string;
}

export function SiTokenMeter({
  used = 0,
  total,
  label = "context",
  pricePerMillion,
  className,
}: SiTokenMeterProps) {
  return (
    <SiScope className={className ? `block ${className}` : "block"}>
      <TokenMeter
        used={used}
        total={total}
        label={label}
        pricePerMillion={pricePerMillion}
      />
    </SiScope>
  );
}
