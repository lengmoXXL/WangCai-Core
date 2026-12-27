import type { Dispose } from '@lengmoxxl/sdk/channel';
import type { AgentDownload } from '../main/agent';
import { call } from './bridge';

/** The download of the agent the machines run, in the corner of the pane that waits for a terminal: that it is
 * under way, or why it stopped and what starts it again. */
export function agentDownload(disposers: Dispose[]) {
  const element = document.createElement('div');
  element.className = 'agent-download';
  element.setAttribute('role', 'status');
  element.hidden = true;
  const label = document.createElement('span');
  const reason = document.createElement('span');
  reason.className = 'reason';
  const retry = document.createElement('button');
  retry.type = 'button';
  retry.textContent = '重试';
  retry.onclick = () => {
    retry.disabled = true;
    void call('agent-retry').catch(() => {
      // The download failure already reaches the pane through core:agent; re-enable for another press.
      retry.disabled = false;
    });
  };
  element.append(label, reason, retry);
  disposers.push(window.wangcai.subscribe('core:agent', (value) => {
    const { stage, message } = value as AgentDownload;
    const failed = stage === 'failed';
    element.hidden = stage === 'ready';
    element.dataset.stage = stage;
    label.textContent = failed ? '下载 wangcai 失败' : '正在下载 wangcai…';
    // The last line of the report is what went wrong with the last attempt; the whole of it, URL and all, is the
    // tooltip.
    const report = message ?? '';
    reason.textContent = failed ? report.slice(report.lastIndexOf('\n') + 1) : '';
    reason.title = report;
    reason.hidden = !failed;
    retry.hidden = !failed;
    retry.disabled = false;
  }));
  return element;
}