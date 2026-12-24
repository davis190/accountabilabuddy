"""AgentCore Runtime entry point (copied to main.py at the root of the deployment zip)."""

from abbagent.agent.runtime import app

if __name__ == "__main__":
    app.run()
