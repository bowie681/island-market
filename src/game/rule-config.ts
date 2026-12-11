import { islandResourceLimit } from "../shared/model";
import type { DevelopmentKind, Phase, SeatCount } from "../shared/model";

export interface IslandRuleConfig {
  readonly bankSize: number;
  readonly developmentCounts: Readonly<Record<DevelopmentKind, number>>;
  readonly partnerOffset: number | null;
  readonly deadlines: Readonly<Record<Phase, number | null>>;
  readonly partnerActionSeconds: number | null;
}

const DEADLINES = {
  lobby: null, "setup-settlement": 90, "setup-road": 60, roll: 45, discard: 90,
  robber: 45, steal: 30, action: 90, "free-roads": 60, finished: null,
} as const satisfies IslandRuleConfig["deadlines"];

const BASE = {
  bankSize: islandResourceLimit("base_4"),
  developmentCounts: { knight: 14, "victory-point": 5, "road-building": 2, "year-of-plenty": 2, monopoly: 2 },
  partnerOffset: null,
  deadlines: DEADLINES,
  partnerActionSeconds: null,
} satisfies IslandRuleConfig;

const PAIRED = {
  bankSize: islandResourceLimit("paired_2025"),
  developmentCounts: { knight: 20, "victory-point": 5, "road-building": 3, "year-of-plenty": 3, monopoly: 3 },
  partnerOffset: 3,
  deadlines: DEADLINES,
  partnerActionSeconds: null,
} satisfies IslandRuleConfig;

const HOUSE = {
  bankSize: islandResourceLimit("house_37_v1"),
  developmentCounts: { knight: 28, "victory-point": 10, "road-building": 4, "year-of-plenty": 4, monopoly: 4 },
  partnerOffset: 3,
  deadlines: DEADLINES,
  partnerActionSeconds: 45,
} satisfies IslandRuleConfig;

const CONFIGS: Record<SeatCount, IslandRuleConfig> = {
  4: BASE, 5: PAIRED, 6: PAIRED, 7: HOUSE, 8: { ...HOUSE, partnerOffset: 4 },
};

export function islandRulesForSeats(seatCount: SeatCount): IslandRuleConfig {
  return structuredClone(CONFIGS[seatCount]);
}
