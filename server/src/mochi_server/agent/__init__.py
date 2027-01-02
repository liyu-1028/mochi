"""Agent 认知核心（M0-S1 echo 桩 → M0-S2 真实模型适配层 → M1-S4 langchain）。"""

from .adapters import ChatMessage, LangChainAdapter, ProviderAdapter
from .agno_agent import AgnoAgentService
from .echo_agent import EchoAgentService
from .errors import AgentError
from .llm_agent import LLMAgentService
from .ollama_probe import OllamaProbeResult, probe_ollama
from .registry import AgentFactory, ProviderRegistry
from .run_manager import RunManager
from .service import AgentContext, AgentEvent, AgentService
from .tools import (
    DangerLevel,
    ToolExecution,
    ToolPolicy,
    ToolRegistry,
    ToolRegistryError,
    ToolSpec,
    register_builtin_tools,
)

__all__ = [
    "AgentContext",
    "AgentError",
    "AgentEvent",
    "AgentFactory",
    "AgentService",
    "AgnoAgentService",
    "ChatMessage",
    "DangerLevel",
    "EchoAgentService",
    "LLMAgentService",
    "LangChainAdapter",
    "OllamaProbeResult",
    "ProviderAdapter",
    "ProviderRegistry",
    "RunManager",
    "ToolExecution",
    "ToolPolicy",
    "ToolRegistry",
    "ToolRegistryError",
    "ToolSpec",
    "probe_ollama",
    "register_builtin_tools",
]
