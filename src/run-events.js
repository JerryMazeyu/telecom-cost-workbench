// Each stage start is a new turn, including a second visit to the same Agent.
export function applyTurnEvent(turns, event) {
  const last = turns.at(-1);
  if (event.type === 'finish' && last?.status === 'running' && event.status === 'interrupted') last.status = 'interrupted';
  const stageId = event.stage?.id || event.stageId;
  if (!stageId) return;
  if (event.type === 'stage' && event.stage.status === 'running') {
    turns.push({ id: stageId, agent: event.stage.agent, startedAt: event.stage.startedAt, status: 'running',
      turnId: event.seq, round: event.audit?.phase?.round });
    return;
  }
  const turn = turns.findLast((item) => item.id === stageId);
  if (!turn) return;
  if (event.type === 'stage') Object.assign(turn, event.stage);
  if (event.type === 'delta') {
    if (event.text) turn.output = turn.output ? turn.output + event.text : event.text.replace(/^\n/, '');
    if (event.structured) turn.structuredOutput = (turn.structuredOutput || '') + event.structured;
  }
}
