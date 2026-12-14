import { spawnSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { delimiter, join, resolve } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';

const temporaryDirectories: string[] = [];
const script = resolve('ios-simulator/wait-ios-simulator.sh');

interface SimulatorRuntime {
  identifier: string;
  version: string;
  platform: string;
  isAvailable: boolean;
}

interface SimulatorDevice {
  name: string;
  udid: string;
  isAvailable: boolean;
  state: string;
}

function runSelection(runtimes: SimulatorRuntime[], devices: Record<string, SimulatorDevice[]>, osVersion = '27') {
  const directory = mkdtempSync(join(tmpdir(), 'simulator-selection-'));
  temporaryDirectories.push(directory);
  writeFileSync(join(directory, 'runtimes.json'), JSON.stringify({ runtimes }));
  writeFileSync(join(directory, 'devices.json'), JSON.stringify({ devices }));
  writeFileSync(join(directory, 'output'), '');
  writeFileSync(
    join(directory, 'xcrun'),
    `#!/bin/bash
case "$*" in
  'simctl list runtimes -j') cat "$SIMULATOR_FIXTURES/runtimes.json" ;;
  'simctl list devices available -j') cat "$SIMULATOR_FIXTURES/devices.json" ;;
  *) echo "Unexpected xcrun command: $*" >&2; exit 1 ;;
esac
`,
    { mode: 0o755 },
  );
  // Never allow the runtime-recovery path to change the host running these tests.
  writeFileSync(join(directory, 'sudo'), '#!/bin/bash\nexit 1\n', { mode: 0o755 });

  const result = spawnSync('bash', [script], {
    encoding: 'utf8',
    timeout: 5000,
    env: {
      ...process.env,
      PATH: `${directory}${delimiter}${process.env.PATH}`,
      SIMULATOR_FIXTURES: directory,
      GITHUB_ACTIONS: 'true',
      GITHUB_OUTPUT: join(directory, 'output'),
      INPUT_PLATFORM: 'iOS',
      INPUT_OS_VERSION: osVersion,
      INPUT_DEVICE: 'iPhone 18 Pro',
      INPUT_BOOT: 'false',
      INPUT_WARM_XCODEBUILD_SETTINGS: 'false',
      INPUT_TIMEOUT: '1',
      INPUT_INTERVAL: '1',
    },
  });
  return { ...result, output: readFileSync(join(directory, 'output'), 'utf8') };
}

const pro: SimulatorDevice = {
  name: 'iPhone 18 Pro',
  udid: '11111111-1111-4111-8111-111111111111',
  isAvailable: true,
  state: 'Shutdown',
};
const duo: SimulatorDevice = {
  name: 'iPhone Duo',
  udid: '22222222-2222-4222-8222-222222222222',
  isAvailable: true,
  state: 'Shutdown',
};
const regularRuntime: SimulatorRuntime = {
  identifier: 'com.apple.CoreSimulator.SimRuntime.iOS-27-2',
  version: '27.2',
  platform: 'iOS',
  isAvailable: true,
};
const deviceSpecificRuntime: SimulatorRuntime = {
  ...regularRuntime,
  identifier: 'com.apple.CoreSimulator.SimRuntime.iOS-27-2-iPhone19-4',
};

afterEach(() => {
  for (const directory of temporaryDirectories.splice(0)) {
    rmSync(directory, { recursive: true, force: true });
  }
});

describe('iOS simulator selection', () => {
  it.each(['27', '27.2', ''])('selects a runtime containing the requested model with OS filter %j', (osVersion) => {
    const result = runSelection(
      [regularRuntime, deviceSpecificRuntime],
      {
        [regularRuntime.identifier]: [pro],
        [deviceSpecificRuntime.identifier]: [duo],
      },
      osVersion,
    );

    expect(result.status, result.stdout + result.stderr).toBe(0);
    expect(result.output).toBe('udid=11111111-1111-4111-8111-111111111111\nruntime=27.2\n');
  });

  it('uses an older matching runtime when only it contains the requested model', () => {
    const olderRuntime = {
      ...regularRuntime,
      identifier: 'com.apple.CoreSimulator.SimRuntime.iOS-27-1',
      version: '27.1',
    };
    const result = runSelection([olderRuntime, deviceSpecificRuntime], {
      [olderRuntime.identifier]: [pro],
      [deviceSpecificRuntime.identifier]: [duo],
    });

    expect(result.status, result.stdout + result.stderr).toBe(0);
    expect(result.output).toBe('udid=11111111-1111-4111-8111-111111111111\nruntime=27.1\n');
  });

  it('selects the newest matching runtime that contains the requested model', () => {
    const olderRuntime = {
      ...regularRuntime,
      identifier: 'com.apple.CoreSimulator.SimRuntime.iOS-27-1',
      version: '27.1',
    };
    const result = runSelection([regularRuntime, olderRuntime], {
      [olderRuntime.identifier]: [{ ...pro, udid: duo.udid }],
      [regularRuntime.identifier]: [pro],
    });

    expect(result.status, result.stdout + result.stderr).toBe(0);
    expect(result.output).toBe('udid=11111111-1111-4111-8111-111111111111\nruntime=27.2\n');
  });

  it('ignores unavailable runtimes even when they contain the requested model', () => {
    const result = runSelection([regularRuntime, { ...deviceSpecificRuntime, isAvailable: false }], {
      [regularRuntime.identifier]: [pro],
      [deviceSpecificRuntime.identifier]: [{ ...pro, udid: duo.udid }],
    });

    expect(result.status, result.stdout + result.stderr).toBe(0);
    expect(result.output).toBe('udid=11111111-1111-4111-8111-111111111111\nruntime=27.2\n');
  });

  it('does not cross OS majors to find the requested model', () => {
    const newerRuntime = {
      ...regularRuntime,
      identifier: 'com.apple.CoreSimulator.SimRuntime.iOS-28-0',
      version: '28.0',
    };
    const result = runSelection([regularRuntime, newerRuntime], {
      [regularRuntime.identifier]: [pro],
      [newerRuntime.identifier]: [{ ...pro, udid: duo.udid }],
    });

    expect(result.status, result.stdout + result.stderr).toBe(0);
    expect(result.output).toBe('udid=11111111-1111-4111-8111-111111111111\nruntime=27.2\n');
  });

  it('fails rather than using a different minor runtime when an exact version is requested', () => {
    const olderRuntime = {
      ...regularRuntime,
      identifier: 'com.apple.CoreSimulator.SimRuntime.iOS-27-1',
      version: '27.1',
    };
    const result = runSelection(
      [olderRuntime, deviceSpecificRuntime],
      {
        [olderRuntime.identifier]: [pro],
        [deviceSpecificRuntime.identifier]: [duo],
      },
      '27.2',
    );

    expect(result.status).toBe(1);
    expect(result.stdout).toContain("Device 'iPhone 18 Pro' not found");
    expect(result.output).toBe('');
  });

  it('fails explicitly when no matching runtime contains the requested model', () => {
    const result = runSelection([deviceSpecificRuntime], {
      [deviceSpecificRuntime.identifier]: [duo],
    });

    expect(result.status).toBe(1);
    expect(result.stdout).toContain("Device 'iPhone 18 Pro' not found");
    expect(result.output).toBe('');
  });
});
