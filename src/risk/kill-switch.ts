import type { TimestampMs, UserRole } from '../core/types';
import { AuthorizationError, ValidationError } from '../core/errors';

export const KILL_SWITCH_RESET_CONFIRMATION = 'CONFIRM_KILL_SWITCH_RESET';

export interface KillSwitchSnapshot {
  readonly active: boolean;
  readonly reason: string | null;
  readonly activatedAt: TimestampMs | null;
  readonly activatedBy: string | null;
  readonly resetAt: TimestampMs | null;
  readonly resetBy: string | null;
  readonly activationCount: number;
}

/**
 * Independent emergency trading halt control.
 * Strategy code must never hold a reference capable of resetting this switch.
 */
export class KillSwitch {
  private active = false;
  private reason: string | null = null;
  private activatedAt: TimestampMs | null = null;
  private activatedBy: string | null = null;
  private resetAt: TimestampMs | null = null;
  private resetBy: string | null = null;
  private activationCount = 0;

  public activate(reason: string, actorId: string, timestamp: TimestampMs): KillSwitchSnapshot {
    const trimmed = reason.trim();
    if (trimmed.length === 0) {
      throw new ValidationError('Kill switch activation requires a non-empty reason');
    }
    if (!this.active) {
      this.active = true;
      this.reason = trimmed;
      this.activatedAt = timestamp;
      this.activatedBy = actorId;
      this.activationCount += 1;
    }
    return this.getSnapshot();
  }

  public reset(
    actorId: string,
    actorRole: UserRole,
    confirmation: string,
    timestamp: TimestampMs,
  ): KillSwitchSnapshot {
    if (actorRole !== 'Administrator') {
      throw new AuthorizationError('Only an Administrator may reset the kill switch');
    }
    if (confirmation !== KILL_SWITCH_RESET_CONFIRMATION) {
      throw new ValidationError('Invalid kill switch reset confirmation token');
    }
    this.active = false;
    this.resetAt = timestamp;
    this.resetBy = actorId;
    return this.getSnapshot();
  }

  public isActive(): boolean {
    return this.active;
  }

  public getSnapshot(): KillSwitchSnapshot {
    return Object.freeze({
      active: this.active,
      reason: this.reason,
      activatedAt: this.activatedAt,
      activatedBy: this.activatedBy,
      resetAt: this.resetAt,
      resetBy: this.resetBy,
      activationCount: this.activationCount,
    });
  }
}
