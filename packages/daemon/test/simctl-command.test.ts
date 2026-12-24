// Which simulators a shell command an agent ran boots, installs on or launches on.
import { describe, expect, it } from 'vitest';
import { simulatorsCreated, simulatorsDriven } from '../src/simctl-command.ts';

describe('the simulators a shell command drives', () => {
  it('finds the device a boot, an install or a launch names', () => {
    expect(simulatorsDriven('xcrun simctl boot 5F0C3D4A-1111')).toEqual(['5F0C3D4A-1111']);
    expect(simulatorsDriven('xcrun simctl install booted build/App.app')).toEqual(['booted']);
    expect(simulatorsDriven('xcrun simctl launch booted com.acme.app')).toEqual(['booted']);
  });

  it('finds none in a command that only reads simulators, or drives them another way', () => {
    for (const command of ['xcrun simctl list -j', 'xcrun simctl shutdown all', 'xcrun simctl io booted screenshot a.png', 'xcodebuild -scheme App test', 'xcrun simctl', 'xcrun simctl boot', '']) {
      expect(simulatorsDriven(command)).toEqual([]);
    }
  });

  it('reads a quoted or escaped device name as one name', () => {
    expect(simulatorsDriven('xcrun simctl boot "iPhone 17 Pro"')).toEqual(['iPhone 17 Pro']);
    expect(simulatorsDriven("xcrun simctl boot 'iPhone 17 Pro'")).toEqual(['iPhone 17 Pro']);
    expect(simulatorsDriven('xcrun simctl boot iPhone\\ 17\\ Pro')).toEqual(['iPhone 17 Pro']);
  });

  it('finds each one in a chain, a pipe, a subshell or over several lines', () => {
    expect(simulatorsDriven('cd ios && xcrun simctl boot A || true; open -a Simulator')).toEqual(['A']);
    expect(simulatorsDriven('xcrun simctl boot A 2>&1 | tail -5')).toEqual(['A']);
    expect(simulatorsDriven('xcrun simctl boot A&&xcrun simctl boot B')).toEqual(['A', 'B']);
    expect(simulatorsDriven('PID=$(xcrun simctl launch A com.acme.app)')).toEqual(['A']);
    expect(simulatorsDriven('echo "$(xcrun simctl launch A com.acme.app)"')).toEqual(['A']);
    expect(simulatorsDriven('make app\nxcrun simctl install \\\n  A build/App.app\n')).toEqual(['A']);
    expect(simulatorsDriven('if true; then xcrun simctl boot A; fi')).toEqual(['A']);
  });

  it('names a device once, however often the command drives it', () => {
    expect(simulatorsDriven('xcrun simctl boot A; xcrun simctl install A App.app; xcrun simctl launch A com.acme.app')).toEqual(['A']);
  });

  it('skips the options before the device', () => {
    expect(simulatorsDriven('xcrun simctl launch --console-pty --terminate-running-process A com.acme.app')).toEqual(['A']);
  });

  it('finds simctl by its path, and behind what runs it', () => {
    expect(simulatorsDriven('/usr/bin/xcrun simctl boot A')).toEqual(['A']);
    expect(simulatorsDriven('xcrun --sdk iphonesimulator simctl boot A')).toEqual(['A']);
    expect(simulatorsDriven('SIMCTL_CHILD_DEBUG=1 xcrun simctl launch A com.acme.app')).toEqual(['A']);
    expect(simulatorsDriven('time timeout 60 xcrun simctl boot A')).toEqual(['A']);
    expect(simulatorsDriven('bash -lc "cd ios && xcrun simctl boot \'iPhone 17 Pro\'"')).toEqual(['iPhone 17 Pro']);
    // As Codex's argv reads once it is joined.
    expect(simulatorsDriven('bash -lc xcrun simctl boot A')).toEqual(['A']);
  });

  it('is not taken in by the words in a string, a comment, a search or a file being written', () => {
    expect(simulatorsDriven('echo "run xcrun simctl boot A; then wait"')).toEqual([]);
    expect(simulatorsDriven("git commit -m 'Use xcrun simctl boot A && launch'")).toEqual([]);
    expect(simulatorsDriven('rg simctl boot docs')).toEqual([]);
    expect(simulatorsDriven('ls # xcrun simctl boot A')).toEqual([]);
    expect(simulatorsDriven("cat > run.sh <<'EOF'\nxcrun simctl boot A\nEOF\nchmod +x run.sh")).toEqual([]);
  });

  it('is not taken in by a commit message or a description written in a substitution', () => {
    const body = (text: string) => `git commit -m "$(cat <<'EOF'\n${text}\nEOF\n)"`;
    expect(simulatorsDriven(body('1) Say "hi\nxcrun simctl boot A\n"'))).toEqual([]);
    expect(simulatorsDriven(body("Don't boot (yet:\n```\nxcrun simctl boot A\n```"))).toEqual([]);
    expect(simulatorsDriven(`${body("Don't wait")} && xcrun simctl boot A`)).toEqual(['A']);
    expect(simulatorsDriven('echo "$(echo "a ) $(echo ")")")" && xcrun simctl boot A')).toEqual(['A']);
    expect(simulatorsDriven("X=$(ls # don't\n) && xcrun simctl boot A")).toEqual(['A']);
  });

  it('gives up on commands nested past any real one, rather than fail', () => {
    expect(simulatorsDriven(`${'$('.repeat(5000)}xcrun simctl boot A`)).toEqual([]);
    expect(simulatorsDriven(`${'"$('.repeat(5000)}xcrun simctl boot A`)).toEqual([]);
  });

  it('reads on after a file being written', () => {
    expect(simulatorsDriven('cat > a.txt <<EOF\nhello\nEOF\nxcrun simctl boot A')).toEqual(['A']);
  });

  it('leaves alone a device set of its own, which the simulator list does not show', () => {
    expect(simulatorsDriven('xcrun simctl --set /tmp/devices boot A')).toEqual([]);
  });

  it('fills in a variable the command itself set', () => {
    expect(simulatorsDriven('UDID=A; xcrun simctl boot "$UDID" && xcrun simctl launch ${UDID} com.acme.app')).toEqual(['A']);
    expect(simulatorsDriven("export NAME='iPhone 17 Pro'\nxcrun simctl boot \"$NAME\"")).toEqual(['iPhone 17 Pro']);
    expect(simulatorsDriven('UDID=A; UDID=$(cat udid); xcrun simctl boot $UDID')).toEqual([null]);
  });

  it('says which device a variable holds when the command made it', () => {
    const made = [{ created: 'Test Phone' }];
    expect(simulatorsDriven('U=$(xcrun simctl create "Test Phone" "iPhone 17 Pro"); xcrun simctl boot "$U"')).toEqual(made);
    expect(simulatorsDriven("export U=`xcrun simctl create 'Test Phone' com.acme.type`\nxcrun simctl boot $U && xcrun simctl launch ${U} com.acme.app")).toEqual(made);
    expect(simulatorsDriven('NAME="Test Phone"; U="$(xcrun simctl create "$NAME" type 2>/dev/null | tail -1)"; V=$U; xcrun simctl boot "$V"')).toEqual(made);
    expect(simulatorsDriven('if ! U=$(xcrun simctl create "Test Phone" type); then exit 1; fi; xcrun simctl boot $U')).toEqual(made);
    expect(simulatorsDriven('xcrun simctl boot "$(xcrun simctl create "Test Phone" type)"')).toEqual(made);
    expect(simulatorsDriven("bash -c 'U=$(xcrun simctl create \"Test Phone\" type); xcrun simctl boot $U'")).toEqual(made);
  });

  it("does not take a variable for the device made when it may hold another", () => {
    for (const command of [
      'U=$(xcrun simctl create "$NAME" type); xcrun simctl boot $U',
      'U=$(cat udid || xcrun simctl create A type); xcrun simctl boot $U',
      'U=$(xcrun simctl create A type || cat udid); xcrun simctl boot $U',
      'U=$(xcrun simctl create A type || head -1 udid); xcrun simctl boot $U',
      'U=$(xcrun simctl create A type && grep x udid); xcrun simctl boot $U',
      'U=$(xcrun simctl create A type; head -1 udid); xcrun simctl boot $U',
      'U=$(xcrun simctl create A-$$ type); xcrun simctl boot $U',
      'U=$(xcrun simctl create A type)$(cat udid); xcrun simctl boot $U',
      'U=$(cat udid)$(xcrun simctl create A type); xcrun simctl boot $U',
      'U=$(xcrun simctl create A type)-x; xcrun simctl boot $U',
      'U=$(xcrun simctl create A type); U=$(cat udid); xcrun simctl boot $U',
      'U=$(xcrun simctl --set /tmp/devices create A type); xcrun simctl boot $U',
    ]) {
      expect(simulatorsDriven(command)).toEqual([null]);
    }
  });

  it('finds the names of the devices a command makes', () => {
    expect(simulatorsCreated('U=$(xcrun simctl create A type); N=B; xcrun simctl create $N type; xcrun simctl create "x-$$" type; xcrun simctl create "$X" type')).toEqual(['A', 'B', null]);
    expect(simulatorsCreated('xcrun simctl boot A; echo "simctl create B type"')).toEqual([]);
  });

  it('gives a device named by a variable as null: only the shell knows which it is', () => {
    expect(simulatorsDriven('UDID=$(cat udid); xcrun simctl boot "$UDID"')).toEqual([null]);
    expect(simulatorsDriven('xcrun simctl boot `cat udid`')).toEqual([null]);
    expect(simulatorsDriven("xcrun simctl boot '$5 phone'")).toEqual(['$5 phone']);
  });
});
