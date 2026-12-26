import type { AgentIpcApi } from '../../types/agent'

export function getAgentApi(): AgentIpcApi {
  return window.api as unknown as AgentIpcApi
}
