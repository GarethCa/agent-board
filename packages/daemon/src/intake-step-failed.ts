// What a decider throws when its step fails after spending money, and what is said of a quick agent's why outside
// its trail. A leaf: the engine, the deciders and the outcomes all import it, and it imports none of them.

/** Said in place of a quick agent's why outside its trail: the model's words on the item, which the item could steer. */
export const QUICK_AGENT_WHY = 'Claude’s answer; its why is in the trail';

/** A step that failed after it had spent money: the trail keeps what it cost (in dollars) beside why it failed. */
export class IntakeStepFailed extends Error {
  readonly cost: number | undefined;

  constructor(message: string, cost?: number) {
    super(message);
    this.cost = cost;
  }
}
