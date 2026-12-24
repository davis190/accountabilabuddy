"""SSM Parameter Store secrets under SSM_PREFIX (cached per container). Tests set SECRET_<NAME> env vars."""

from __future__ import annotations

import functools
import os

import boto3


def _env_name(name: str) -> str:
    return "SECRET_" + name.upper().replace("/", "_")


@functools.cache
def get_secret(name: str) -> str:
    if (v := os.environ.get(_env_name(name))) is not None:
        return v
    from abbagent.settings import get_settings

    resp = boto3.client("ssm").get_parameter(Name=f"{get_settings().ssm_prefix}/{name}", WithDecryption=True)
    return resp["Parameter"]["Value"]


def get_optional(name: str) -> str | None:
    try:
        return get_secret(name) or None
    except Exception:
        return None
