import { describe, expect, it } from 'vitest';
import { machineFacts, osNameOf, tmuxVersionOf } from '../support/machine-facts.ts';

describe('the machine a run ran on', () => {
  it("names the system by os-release's PRETTY_NAME, quoted or not", () => {
    expect(
      osNameOf('NAME="Ubuntu"\nVERSION_ID="22.04"\nPRETTY_NAME="Ubuntu 22.04.5 LTS"\nID=ubuntu\n'),
    ).toBe('Ubuntu 22.04.5 LTS');
    expect(osNameOf('ID=alpine\nPRETTY_NAME=Alpine\n')).toBe('Alpine');
  });

  it('names it by NAME and VERSION_ID when there is no PRETTY_NAME, and says unknown with neither', () => {
    expect(osNameOf('NAME="Debian GNU/Linux"\nVERSION_ID="13"\n')).toBe('Debian GNU/Linux 13');
    expect(osNameOf('ID=custom\n')).toBe('unknown');
    expect(osNameOf(undefined)).toBe('unknown');
  });

  it("reads tmux's version as tmux -V prints it, and none when it printed nothing", () => {
    expect(tmuxVersionOf('tmux 3.2a\n')).toBe('3.2a');
    expect(tmuxVersionOf('tmux next-3.6\n')).toBe('next-3.6');
    expect(tmuxVersionOf(undefined)).toBe('none');
    expect(tmuxVersionOf('')).toBe('none');
  });

  it('gathers the platform, the system, the kernel, the architecture and tmux', () => {
    expect(
      machineFacts({
        platform: 'linux',
        arch: 'x64',
        kernel: '6.6.87.2-microsoft-standard-WSL2',
        osRelease: 'PRETTY_NAME="Ubuntu 22.04.5 LTS"\n',
        tmuxPrinted: 'tmux 3.2a\n',
      }),
    ).toEqual({
      platform: 'linux',
      os: 'Ubuntu 22.04.5 LTS',
      kernel: '6.6.87.2-microsoft-standard-WSL2',
      arch: 'x64',
      tmux: '3.2a',
    });
  });
});
