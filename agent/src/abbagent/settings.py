"""Environment settings and packaged YAML config."""

from __future__ import annotations

import functools
import os
from dataclasses import dataclass
from importlib import resources

import yaml


@dataclass(frozen=True)
class Settings:
    stage: str
    ssm_prefix: str
    events_table: str
    agent_queue_url: str
    agent_runtime_arn: str
    app_api_function: str
    memory_id: str
    app_origin: str


@functools.cache
def get_settings() -> Settings:
    e = os.environ
    return Settings(
        stage=e.get("STAGE", "dev"),
        ssm_prefix=e.get("SSM_PREFIX", "/accountabilabuddy"),
        events_table=e.get("EVENTS_TABLE", ""),
        agent_queue_url=e.get("AGENT_QUEUE_URL", ""),
        agent_runtime_arn=e.get("AGENT_RUNTIME_ARN", ""),
        app_api_function=e.get("APP_API_FUNCTION", ""),
        memory_id=e.get("MEMORY_ID", ""),
        app_origin=e.get("APP_ORIGIN", "https://accountabilabuddy.claytondavis.dev"),
    )


@functools.cache
def load_config(name: str) -> dict:
    return yaml.safe_load(resources.files("abbagent.config").joinpath(f"{name}.yaml").read_text()) or {}


def load_prompt(name: str) -> str:
    return resources.files("abbagent.prompts").joinpath(f"{name}.md").read_text()
