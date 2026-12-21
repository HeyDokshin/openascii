import type { EffectSpec } from '@openascii/sdk';
import { describe, expect, it } from 'vitest';
import { AUTO_USE_DEFAULTS, allAuto, autoProfile, cycleAll, wantsCast, wantsPotion } from '../../src/mods/core/game/autoUse';

const D = AUTO_USE_DEFAULTS;
const fx = (a: { effect: string; params?: unknown }[]): EffectSpec[] => a as EffectSpec[];
const area = fx([{ effect: 'core:damage_area', params: { range: 8, damage: 1 } }]);

describe('autoProfile', () => {
  it('an area or target damage is an attack that reaches its range', () => {
    expect(autoProfile(area, D, 60)).toEqual({ kind: 'attack', reach: 8, holdTicks: 0 });
    const both = fx([{ effect: 'core:damage_target', params: { range: 12, damage: 1 } }, ...area]);
    expect(autoProfile(both, D, 60).reach).toBe(12);
  });
  it('a projectile reaches the projectile reach', () => {
    expect(autoProfile(fx([{ effect: 'core:projectile', params: { sprite: 'core:bolt', speed: 40, damage: 1 } }]), D, 60).reach).toBe(30);
  });
  it('an attack wins over a heal in the same skill', () => {
    expect(autoProfile(fx([{ effect: 'core:heal', params: { share: 0.3 } }, ...area]), D, 60).kind).toBe('attack');
  });
  it('only heals make a heal', () => {
    expect(autoProfile(fx([{ effect: 'core:heal', params: { share: 0.3 } }]), D, 60).kind).toBe('heal');
  });
  it('buffs and shields are support that holds for the longest seconds', () => {
    const both = fx([{ effect: 'core:buff', params: { stat: 'core:armour', op: 'flat', value: 5, seconds: 6 } }, { effect: 'core:shield', params: { amount: 0.2, seconds: 4 } }]);
    expect(autoProfile(both, D, 60)).toEqual({ kind: 'support', reach: 0, holdTicks: 360 });
  });
  it('an unknown effect is support with no hold', () => {
    expect(autoProfile(fx([{ effect: 'mod:unknown', params: {} }]), D, 60)).toEqual({ kind: 'support', reach: 0, holdTicks: 0 });
  });
  it('a heal and a buff together are support', () => {
    expect(autoProfile(fx([{ effect: 'core:heal', params: { share: 0.3 } }, { effect: 'core:taunt', params: { seconds: 2 } }]), D, 60).kind).toBe('support');
  });
});

describe('wantsCast', () => {
  const v = (nearestGap: number, lifeShare = 1, holding = false) => ({ nearestGap, lifeShare, holding });
  it('an attack casts when the nearest enemy is within reach', () => {
    const atk = autoProfile(area, D, 60);
    expect(wantsCast(atk, v(8), D)).toBe(true);
    expect(wantsCast(atk, v(8.5), D)).toBe(false);
    expect(wantsCast(atk, v(Infinity), D)).toBe(false);
  });
  it('a heal casts below the share, not at it', () => {
    const heal = autoProfile(fx([{ effect: 'core:heal', params: { share: 0.3 } }]), D, 60);
    expect(wantsCast(heal, v(Infinity, 0.49), D)).toBe(true);
    expect(wantsCast(heal, v(Infinity, 0.5), D)).toBe(false);
  });
  it('support casts with an enemy near, not while held', () => {
    const sup = autoProfile(fx([{ effect: 'core:buff', params: { seconds: 6 } }]), D, 60);
    expect(wantsCast(sup, v(12), D)).toBe(true);
    expect(wantsCast(sup, v(13), D)).toBe(false);
    expect(wantsCast(sup, v(5, 1, true), D)).toBe(false);
    expect(wantsCast(sup, v(Infinity), D)).toBe(false);
  });
});

describe('wantsPotion', () => {
  it('drinks below the share with a charge left', () => {
    expect(wantsPotion(0.34, 1, D)).toBe(true);
    expect(wantsPotion(0.35, 1, D)).toBe(false);
    expect(wantsPotion(0.1, 0, D)).toBe(false);
  });
});

describe('auto flags', () => {
  it('cycleAll turns everything off, then on', () => {
    const f = allAuto();
    expect(cycleAll(f)).toBe(false);
    expect(f).toEqual({ skills: [false, false, false], potion: false });
    f.skills[1] = true;
    expect(cycleAll(f)).toBe(false);
    expect(cycleAll(f)).toBe(true);
    expect(f).toEqual(allAuto());
  });
});
