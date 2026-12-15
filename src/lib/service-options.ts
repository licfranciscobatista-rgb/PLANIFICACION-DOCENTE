import type { ServiceOptions } from './model';

type DemoEnvironment = {
  DEMO_TODAY?: string;
  DEMO_NOTE?: string;
  DEMO_SEED_ROSTER?: string;
};

export function createRegistroServiceOptions(demo: boolean, env?: DemoEnvironment): ServiceOptions {
  const config = env ?? {
    DEMO_TODAY: process.env.DEMO_TODAY,
    DEMO_NOTE: process.env.DEMO_NOTE,
    DEMO_SEED_ROSTER: process.env.DEMO_SEED_ROSTER,
  };
  const simulatedToday = demo ? config.DEMO_TODAY : undefined;
  const demoNote = demo ? config.DEMO_NOTE : undefined;
  return {
    demo,
    ...(demo ? { seedDemoRoster: config.DEMO_SEED_ROSTER !== 'false' } : {}),
    ...(simulatedToday ? { today: () => simulatedToday } : {}),
    ...(demoNote ? { demoNote } : {}),
  };
}
