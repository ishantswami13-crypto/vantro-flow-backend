"""Sample: a made-up bot that reminds customers of a payment."""
import os
from langgraph.prebuilt import create_react_agent
from openai import AzureOpenAI
from elevenlabs.client import ElevenLabs
# from anthropic import Anthropic      <- tried once, not in use

client = AzureOpenAI(azure_endpoint="https://sample-lender.openai.azure.com", api_version="2025-01-01")
MODEL = "gpt-4o-mini"
voice = ElevenLabs(api_key=os.environ["ELEVENLABS_API_KEY"])
STT_URL = "https://api.sarvam.ai/speech-to-text"
