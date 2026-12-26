#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""
Halvor AI finder. Lists places where AI models and agents are probably in use.

Run it inside your own network, on folders of code and settings and on exported
proxy, firewall or DNS logs. It needs Python 3.6 or later and nothing else.

    python3 ai_finder.py --code /srv/apps --logs /var/log/squid
    python3 ai_finder.py --code D:\\apps --code D:\\risk --logs E:\\export.csv --out C:\\result

It writes two files with the same list: ai-finder-result.csv, to read in Excel,
and ai-finder-result.json, to open in Halvor. A person ticks what is right there,
and each one is added as a draft to confirm.

What it does with your files
  - It only reads. It writes its two result files and nothing else, and it will
    not write them inside a folder that it is scanning.
  - It has no code that can connect to a network. Search this file for "import".
  - It never opens data files such as CSV, Excel, Parquet, PDF, pictures or
    databases in a code folder. Settings files (JSON, XML, YAML, SQL) are opened,
    so keep exports of customer data out of the folders you give it.
  - It never loads or runs a model file. It looks at the name, and at the first
    64 KB for the name of the library that made it.
  - The result holds file paths, line numbers, names of AI services, dates, counts
    and internal IP addresses. It never copies a line from your files, so keys,
    web addresses, user names and customer details in them are not repeated.
  - Read the result before you give it to anyone.

What it cannot find is in CANNOT, below, and is repeated in every result.
"""

import argparse
import csv
import datetime
import gzip
import hashlib
import io
import json
import os
import re
import sys

VERSION = "1.0"
FORMAT = 1

CANNOT = [
    "Models inside software you buy, such as a loan system, unless your own code or logs name the AI service behind it. Ask each vendor.",
    "Credit bureau scores and other scores that you receive as a number.",
    "Models in spreadsheets, and scorecards written as plain rules or SQL.",
    "Anything outside the folders and logs it was given, such as other servers, laptops, phones and cloud accounts.",
    "AI services that are not on its list, and addresses hidden behind your own gateway or a different name.",
    "Whether something is really a model, is in use, or matters. A person decides that.",
]

ML, STAT, VISION, GEN, AGENT, OTHER = (
    "Machine learning", "Statistical", "Vision or biometric", "Generative AI", "Agentic AI", "Other AI")

# One entry for each service or library.
#   kind      api: a service that is called; agent: a framework for agents; lib: a
#             library for building models; staff: a website that people use;
#             vendor: a company whose products may contain AI
#   hosts     exact address, or anything under it
#   modules   what code imports (Python, JavaScript, Java, C#, Go, R)
#   packages  what a list of dependencies calls it, where that differs
#   settings  the start of the names of its settings and keys
SERVICES = [
    # Services that are called
    dict(key="openai", name="OpenAI", type=GEN, kind="api", hosts=["api.openai.com"], modules=["openai", "com.openai", "OpenAI", "github.com/openai/openai-go", "github.com/sashabaranov/go-openai"], packages=["openai-java", "OpenAI"], settings=["OPENAI"]),
    dict(key="azure-openai", name="Azure OpenAI", type=GEN, kind="api", hosts=["openai.azure.com", "services.ai.azure.com", "models.ai.azure.com"], modules=["Azure.AI.OpenAI", "com.azure.ai.openai", "@azure/openai", "azure.ai.inference", "@azure-rest/ai-inference"], packages=["azure-ai-openai", "azure-ai-inference"], settings=["AZURE_OPENAI"], code=[r"\b(?:Async)?AzureOpenAI\b", r"\bAzureChatOpenAI\b"]),
    dict(key="azure-ai", name="Azure AI services", type=OTHER, kind="api", hosts=["cognitiveservices.azure.com", "api.cognitive.microsoft.com", "speech.microsoft.com"], modules=["azure.cognitiveservices", "azure.ai.formrecognizer", "azure.ai.documentintelligence", "azure.ai.vision", "microsoft-cognitiveservices-speech-sdk"], packages=["azure-cognitiveservices-speech", "azure-ai-formrecognizer", "azure-ai-documentintelligence"], settings=["AZURE_SPEECH", "AZURE_COGNITIVE", "AZURE_FORM_RECOGNIZER"]),
    dict(key="anthropic", name="Anthropic Claude", type=GEN, kind="api", hosts=["api.anthropic.com"], modules=["anthropic", "@anthropic-ai/sdk", "com.anthropic", "github.com/anthropics/anthropic-sdk-go"], packages=["anthropic-java"], settings=["ANTHROPIC", "CLAUDE_API"]),
    dict(key="gemini", name="Google Gemini", type=GEN, kind="api", hosts=["generativelanguage.googleapis.com"], modules=["google.generativeai", "google.genai", "@google/generative-ai", "@google/genai", "google.golang.org/genai", "com.google.genai"], packages=["google-generativeai", "google-genai"], settings=["GEMINI", "GOOGLE_GENAI", "GOOGLE_GENERATIVE_AI"]),
    dict(key="vertex", name="Google Vertex AI", type=OTHER, kind="api", host_re=r"(?:[a-z0-9-]+-)?aiplatform\.googleapis\.com", modules=["google.cloud.aiplatform", "vertexai", "@google-cloud/vertexai", "@google-cloud/aiplatform", "com.google.cloud.aiplatform", "com.google.cloud.vertexai"], packages=["google-cloud-aiplatform"], settings=["VERTEX"]),
    dict(key="google-ai", name="Google speech, vision and document AI", type=OTHER, kind="api", hosts=["speech.googleapis.com", "texttospeech.googleapis.com", "vision.googleapis.com", "documentai.googleapis.com", "dialogflow.googleapis.com"], modules=["google.cloud.speech", "google.cloud.texttospeech", "google.cloud.vision", "google.cloud.documentai", "google.cloud.dialogflow", "@google-cloud/speech", "@google-cloud/vision", "@google-cloud/documentai", "@google-cloud/dialogflow"], packages=["google-cloud-speech", "google-cloud-texttospeech", "google-cloud-vision", "google-cloud-documentai", "google-cloud-dialogflow"]),
    dict(key="bedrock", name="Amazon Bedrock", type=GEN, kind="api", host_re=r"bedrock(?:-[a-z]+)*\.[a-z0-9-]+\.(?:amazonaws\.com|api\.aws)", modules=["@aws-sdk/client-bedrock-runtime", "@aws-sdk/client-bedrock-agent-runtime", "langchain_aws", "software.amazon.awssdk.services.bedrockruntime"], packages=["langchain-aws"], settings=["BEDROCK"], code=[r"client\(\s*['\"]bedrock(?:-agent)?(?:-runtime)?['\"]"]),
    dict(key="sagemaker", name="Amazon SageMaker", type=ML, kind="api", host_re=r"(?:runtime|api)\.sagemaker\.[a-z0-9-]+\.amazonaws\.com", modules=["sagemaker", "@aws-sdk/client-sagemaker-runtime"], settings=["SAGEMAKER"], code=[r"client\(\s*['\"](?:sagemaker-runtime|runtime\.sagemaker|sagemaker)['\"]"]),
    dict(key="aws-ai", name="Amazon image, document and speech AI", type=OTHER, kind="api", host_re=r"(?:rekognition|textract|comprehend|transcribe|polly|runtime-v2-lex|runtime\.lex)\.[a-z0-9-]+\.amazonaws\.com", modules=["@aws-sdk/client-rekognition", "@aws-sdk/client-textract", "@aws-sdk/client-comprehend", "@aws-sdk/client-transcribe", "@aws-sdk/client-polly"], code=[r"client\(\s*['\"](?:rekognition|textract|comprehend|transcribe|polly|lexv2-runtime)['\"]"]),
    dict(key="elevenlabs", name="ElevenLabs", type=GEN, kind="api", hosts=["api.elevenlabs.io", "elevenlabs.io"], modules=["elevenlabs", "@elevenlabs/elevenlabs-js", "@elevenlabs/client", "@elevenlabs/react"], settings=["ELEVENLABS", "ELEVEN_LABS", "ELEVEN_API", "XI_API"]),
    dict(key="sarvam", name="Sarvam AI", type=GEN, kind="api", hosts=["api.sarvam.ai", "sarvam.ai"], modules=["sarvamai", "livekit.plugins.sarvam"], settings=["SARVAM"]),
    dict(key="gnani", name="Gnani.ai", type=GEN, kind="api", hosts=["gnani.ai", "inya.ai"], settings=["GNANI", "INYA"]),
    dict(key="smallest", name="Smallest.ai", type=GEN, kind="api", hosts=["smallest.ai"], modules=["smallestai"], settings=["SMALLEST_API", "SMALLESTAI"]),
    dict(key="bolna", name="Bolna voice agents", type=AGENT, kind="api", hosts=["bolna.ai", "bolna.dev"], modules=["bolna"], settings=["BOLNA"]),
    dict(key="krutrim", name="Krutrim", type=GEN, kind="api", hosts=["olakrutrim.com"], settings=["KRUTRIM"]),
    dict(key="vapi", name="Vapi voice agents", type=AGENT, kind="api", hosts=["api.vapi.ai"], modules=["@vapi-ai/web", "@vapi-ai/server-sdk"], settings=["VAPI"]),
    dict(key="retell", name="Retell voice agents", type=AGENT, kind="api", hosts=["api.retellai.com"], modules=["retell", "retell-sdk"], settings=["RETELL"]),
    dict(key="deepgram", name="Deepgram", type=OTHER, kind="api", hosts=["api.deepgram.com"], modules=["deepgram", "@deepgram/sdk"], packages=["deepgram-sdk"], settings=["DEEPGRAM"]),
    dict(key="assemblyai", name="AssemblyAI", type=OTHER, kind="api", hosts=["api.assemblyai.com"], modules=["assemblyai"], settings=["ASSEMBLYAI"]),
    dict(key="cohere", name="Cohere", type=GEN, kind="api", hosts=["api.cohere.com", "api.cohere.ai"], modules=["cohere", "cohere-ai"], settings=["COHERE"]),
    dict(key="mistral", name="Mistral", type=GEN, kind="api", hosts=["api.mistral.ai"], modules=["mistralai", "@mistralai/mistralai"], settings=["MISTRAL"]),
    dict(key="groq", name="Groq", type=GEN, kind="api", hosts=["api.groq.com"], modules=["groq", "groq-sdk"], settings=["GROQ"]),
    dict(key="xai", name="xAI Grok", type=GEN, kind="api", hosts=["api.x.ai"], modules=["xai_sdk"], packages=["xai-sdk"], settings=["XAI"]),
    dict(key="deepseek", name="DeepSeek", type=GEN, kind="api", hosts=["api.deepseek.com"], settings=["DEEPSEEK"]),
    dict(key="perplexity-api", name="Perplexity", type=GEN, kind="api", hosts=["api.perplexity.ai"], settings=["PERPLEXITY", "PPLX"]),
    dict(key="openrouter", name="OpenRouter", type=GEN, kind="api", hosts=["openrouter.ai"], settings=["OPENROUTER"]),
    dict(key="together", name="Together AI", type=GEN, kind="api", hosts=["api.together.xyz", "api.together.ai"], modules=["together", "together-ai"], settings=["TOGETHER_API"]),
    dict(key="replicate", name="Replicate", type=OTHER, kind="api", hosts=["api.replicate.com"], modules=["replicate"], settings=["REPLICATE"]),
    dict(key="huggingface", name="Hugging Face", type=OTHER, kind="api", hosts=["api-inference.huggingface.co", "router.huggingface.co", "endpoints.huggingface.cloud"], modules=["huggingface_hub", "@huggingface/inference"], settings=["HUGGINGFACE", "HF"]),
    dict(key="litellm", name="LiteLLM, which calls other AI services", type=GEN, kind="api", modules=["litellm"], settings=["LITELLM"]),
    dict(key="local-llm", name="Language model on your own machine", type=GEN, kind="api", modules=["ollama", "vllm", "llama_cpp"], packages=["llama-cpp-python"], settings=["OLLAMA", "VLLM"], code=[r"(?:localhost|127\.0\.0\.1|ollama):11434\b"]),
    dict(key="sql-ai", name="AI inside the database", type=OTHER, kind="api", code=[r"(?i)\bcreate\s+(?:or\s+replace\s+)?model\s", r"(?i)\bml\.(?:predict|generate_text)\s*\(", r"(?i)\bsnowflake\.cortex\.\w+", r"(?i)\bai_query\s*\("]),
    # Frameworks for agents
    dict(key="langgraph", name="LangGraph", type=AGENT, kind="agent", modules=["langgraph", "@langchain/langgraph"], code=[r"\bcreate_react_agent\b", r"\bAgentExecutor\b", r"\bcreate_tool_calling_agent\b"]),
    dict(key="crewai", name="CrewAI", type=AGENT, kind="agent", modules=["crewai"]),
    dict(key="autogen", name="AutoGen", type=AGENT, kind="agent", modules=["autogen", "autogen_agentchat"], packages=["pyautogen", "autogen-agentchat"]),
    dict(key="openai-agents", name="OpenAI Agents SDK", type=AGENT, kind="agent", modules=["@openai/agents"], packages=["openai-agents"]),
    dict(key="claude-agent", name="Claude Agent SDK", type=AGENT, kind="agent", modules=["claude_agent_sdk", "@anthropic-ai/claude-agent-sdk"], packages=["claude-agent-sdk"]),
    dict(key="google-adk", name="Google Agent Development Kit", type=AGENT, kind="agent", modules=["google.adk"], packages=["google-adk"]),
    dict(key="semantic-kernel", name="Semantic Kernel", type=AGENT, kind="agent", modules=["semantic_kernel", "Microsoft.SemanticKernel"], packages=["semantic-kernel"]),
    dict(key="pydantic-ai", name="Pydantic AI", type=AGENT, kind="agent", modules=["pydantic_ai"], packages=["pydantic-ai"]),
    dict(key="smolagents", name="smolagents", type=AGENT, kind="agent", modules=["smolagents"]),
    dict(key="livekit-agents", name="LiveKit voice agents", type=AGENT, kind="agent", modules=["livekit.agents", "@livekit/agents"], packages=["livekit-agents"]),
    dict(key="pipecat", name="Pipecat voice agents", type=AGENT, kind="agent", modules=["pipecat"], packages=["pipecat-ai"]),
    dict(key="mcp", name="Model Context Protocol, which gives an AI tools", type=AGENT, kind="agent", modules=["mcp", "fastmcp", "@modelcontextprotocol/sdk"]),
    # A chain is not always an agent, so this one says generative AI.
    dict(key="langchain", name="LangChain", type=GEN, kind="api", modules=["langchain", "langchain_core", "langchain_community", "@langchain/core", "dev.langchain4j", "org.springframework.ai"], packages=["langchain4j", "spring-ai-openai", "spring-ai-starter-model-openai"], settings=["LANGCHAIN"]),
    dict(key="llamaindex", name="LlamaIndex", type=GEN, kind="api", modules=["llama_index", "llamaindex"], packages=["llama-index"]),
    # Libraries for building models
    dict(key="sklearn", name="scikit-learn", type=ML, kind="lib", modules=["sklearn"], packages=["scikit-learn"]),
    dict(key="xgboost", name="XGBoost", type=ML, kind="lib", modules=["xgboost", "ml.dmlc.xgboost4j"], packages=["xgboost4j"]),
    dict(key="lightgbm", name="LightGBM", type=ML, kind="lib", modules=["lightgbm"]),
    dict(key="catboost", name="CatBoost", type=ML, kind="lib", modules=["catboost"]),
    dict(key="statsmodels", name="statsmodels", type=STAT, kind="lib", modules=["statsmodels"]),
    dict(key="scorecardpy", name="scorecard library", type=STAT, kind="lib", modules=["scorecardpy", "optbinning", "toad"]),
    dict(key="r-models", name="R modelling library", type=ML, kind="lib", modules=["randomForest", "caret", "glmnet", "ranger", "rpart", "tidymodels", "gbm", "scorecard"]),
    dict(key="sas", name="SAS modelling procedure", type=STAT, kind="lib", code=[r"(?i)^\s*proc\s+(?:logistic|hpsplit|hpforest|hplogistic|reg|genmod|gradboost)\b"], only=[".sas"]),
    dict(key="r-glm", name="regression in R", type=STAT, kind="lib", code=[r"\bglm\s*\("], only=[".r", ".rmd"]),
    dict(key="spark-ml", name="Spark ML", type=ML, kind="lib", modules=["pyspark.ml", "pyspark.mllib", "org.apache.spark.ml"]),
    dict(key="h2o", name="H2O", type=ML, kind="lib", modules=["h2o"]),
    dict(key="tensorflow", name="TensorFlow or Keras", type=ML, kind="lib", modules=["tensorflow", "keras", "@tensorflow/tfjs", "@tensorflow/tfjs-node"]),
    dict(key="torch", name="PyTorch", type=ML, kind="lib", modules=["torch"]),
    dict(key="transformers", name="Hugging Face Transformers", type=ML, kind="lib", modules=["transformers", "sentence_transformers", "@huggingface/transformers"], packages=["sentence-transformers"]),
    dict(key="onnx", name="ONNX Runtime", type=ML, kind="lib", modules=["onnxruntime", "onnxruntime-node", "Microsoft.ML.OnnxRuntime"]),
    dict(key="mlnet", name="ML.NET", type=ML, kind="lib", modules=["Microsoft.ML"]),
    dict(key="face", name="face recognition library", type=VISION, kind="lib", modules=["face_recognition", "insightface", "deepface", "face-api.js"], packages=["face-recognition"]),
    dict(key="ocr", name="document reading library", type=VISION, kind="lib", modules=["pytesseract", "easyocr", "paddleocr", "tesseract.js"]),
    # Companies whose products may contain AI
    dict(key="hyperverge", name="HyperVerge", type=VISION, kind="vendor", hosts=["hyperverge.co"], settings=["HYPERVERGE"]),
    dict(key="idfy", name="IDfy", type=VISION, kind="vendor", hosts=["idfy.com"], settings=["IDFY"]),
    dict(key="signzy", name="Signzy", type=VISION, kind="vendor", hosts=["signzy.com", "signzy.tech", "signzy.app"], settings=["SIGNZY"]),
    dict(key="karza", name="Karza", type=VISION, kind="vendor", hosts=["karza.in"], settings=["KARZA"]),
    # Websites that people use. Looked for in logs only.
    dict(key="chatgpt", name="ChatGPT", type=GEN, kind="staff", hosts=["chatgpt.com", "chat.openai.com"]),
    dict(key="claude-web", name="Claude", type=GEN, kind="staff", hosts=["claude.ai"]),
    dict(key="gemini-web", name="Gemini", type=GEN, kind="staff", hosts=["gemini.google.com", "notebooklm.google.com"]),
    dict(key="copilot", name="Microsoft Copilot", type=GEN, kind="staff", hosts=["copilot.microsoft.com", "copilot.cloud.microsoft"]),
    dict(key="github-copilot", name="GitHub Copilot", type=GEN, kind="staff", hosts=["githubcopilot.com"]),
    dict(key="perplexity", name="Perplexity", type=GEN, kind="staff", hosts=["perplexity.ai"]),
    dict(key="deepseek-web", name="DeepSeek chat", type=GEN, kind="staff", hosts=["chat.deepseek.com"]),
    dict(key="grok-web", name="Grok", type=GEN, kind="staff", hosts=["grok.com"]),
]
BY_KEY = {s["key"]: s for s in SERVICES}

# Names of AI models as they stand in code and settings, and whose they are.
MODEL_NAMES = [
    ("openai", r"(?:gpt-[3-9][a-z0-9.\-]*|text-embedding-(?:3|ada)[a-z0-9\-]*|whisper-1|o[1345](?:-mini|-pro)?)"),
    ("anthropic", r"claude-(?:[2-9]|opus|sonnet|haiku|instant|fable)[a-z0-9.\-]*"),
    ("gemini", r"gemini-[0-9][a-z0-9.\-]*"),
    ("sarvam", r"(?:saaras|saarika|bulbul):v[0-9.]+|sarvam-[a-z0-9\-]+"),
    ("elevenlabs", r"eleven_[a-z0-9_]+"),
    ("mistral", r"(?:mistral|mixtral)-[a-z0-9.\-]+"),
    ("deepseek", r"deepseek-(?:chat|reasoner|coder)[a-z0-9.\-]*"),
]
MODEL_RE = re.compile(r"""(?:["'`=:]\s*)(?:%s)(?=["'`\s,;]|$)""" % "|".join("(?P<m%d>%s)" % (i, p) for i, (_, p) in enumerate(MODEL_NAMES)))
# The services through which a model of that company is also reached.
SAME_MAKER = {"openai": ["azure-openai", "openrouter", "litellm"], "anthropic": ["bedrock", "vertex", "openrouter", "litellm"], "gemini": ["vertex", "openrouter", "litellm"]}

# Model files: ending, what made it, type of model, sure enough by the name alone
MODEL_FILES = {
    ".pkl": ("a saved Python object", ML, False), ".pickle": ("a saved Python object", ML, False), ".joblib": ("a saved Python object", ML, False),
    ".xgb": ("XGBoost", ML, True), ".ubj": ("XGBoost", ML, True), ".bst": ("XGBoost", ML, True), ".lgb": ("LightGBM", ML, True), ".cbm": ("CatBoost", ML, True),
    ".onnx": ("ONNX", ML, True), ".pmml": ("PMML", ML, True), ".mojo": ("H2O", ML, True),
    ".h5": ("Keras", ML, False), ".hdf5": ("Keras", ML, False), ".keras": ("Keras", ML, True), ".tflite": ("TensorFlow", ML, True),
    ".pt": ("PyTorch", ML, True), ".pth": ("PyTorch", ML, True), ".safetensors": ("a neural network", ML, True), ".gguf": ("a language model", GEN, True),
}
INSIDE = [(b"sklearn", "scikit-learn"), (b"xgboost", "XGBoost"), (b"lightgbm", "LightGBM"), (b"catboost", "CatBoost"), (b"statsmodels", "statsmodels"), (b"keras", "Keras"), (b"torch", "PyTorch")]

CODE = {".py", ".pyw", ".js", ".jsx", ".mjs", ".cjs", ".ts", ".tsx", ".java", ".kt", ".scala", ".groovy", ".cs", ".vb", ".go", ".rb", ".php", ".r", ".rmd", ".sas", ".sql", ".sh", ".bash", ".ps1", ".bat", ".cmd", ".pl", ".rs", ".c", ".cc", ".cpp", ".h", ".vue", ".swift", ".dart", ".ipynb"}
CONFIG = {".json", ".yaml", ".yml", ".toml", ".ini", ".cfg", ".conf", ".config", ".properties", ".env", ".xml", ".tf", ".tfvars", ".gradle", ".csproj", ".vbproj", ".service", ".mod"}
NAMED = {"dockerfile", "makefile", "procfile", "jenkinsfile", "pipfile", "gemfile"}
LOCKS = {"package-lock.json", "npm-shrinkwrap.json", "pipfile.lock", "composer.lock", "pnpm-lock.yaml", "yarn.lock", "poetry.lock"}
# Other people's code, and version history.
NOT_OURS = {"node_modules", "site-packages", "dist-packages", "bower_components", "venv", ".venv", ".tox", "__pycache__", ".git", ".svn", ".hg", "vendor", ".next"}
MARKS = {"package.json", "pyproject.toml", "setup.py", "pipfile", "pom.xml", "build.gradle", "go.mod", "gemfile", "composer.json", "dockerfile", "requirements.txt"}
MAX_FILE = 2 * 1024 * 1024
MAX_EVIDENCE = 8

HOST_RE = re.compile(r"(?<![\w.-])((?:[a-z0-9_](?:[a-z0-9_-]{0,62})\.){1,8}[a-z]{2,18})(?![\w-])", re.I)
HOSTS, HOST_PATTERNS, MODULES, PACKAGES, CODE_PATTERNS, SETTINGS = {}, [], {}, {}, [], []
for _s in SERVICES:
    for _h in _s.get("hosts", []):
        HOSTS[_h] = _s["key"]
    if _s.get("host_re"):
        HOST_PATTERNS.append((re.compile(_s["host_re"] + r"\Z", re.I), _s["key"]))
    for _m in _s.get("modules", []):
        MODULES[_m] = _s["key"]
        PACKAGES[_m.lower()] = _s["key"]
    for _p in _s.get("packages", []):
        PACKAGES[_p.lower()] = _s["key"]
    for _c in _s.get("code", []):
        CODE_PATTERNS.append((re.compile(_c), _s["key"], _s.get("only")))
    for _e in _s.get("settings", []):
        SETTINGS.append((_e, _s["key"]))
SETTING_RE = re.compile(r"(?<![A-Z0-9_])(%s)(?:_[A-Z0-9_]*)?(?:KEY|TOKEN|SECRET|ENDPOINT|URL|BASE|HOST|MODEL|DEPLOYMENT|REGION|VERSION)(?![A-Z0-9])" % "|".join(sorted((re.escape(e) for e, _ in SETTINGS), key=len, reverse=True)))
SETTING_KEY = dict(SETTINGS)
# The same in small letters, as in spring.ai.openai.api-key or openaiApiKey. Only names that mean nothing else.
PLAIN_NAMES = {"openai": "openai", "anthropic": "anthropic", "elevenlabs": "elevenlabs", "sarvam": "sarvam", "gemini": "gemini", "deepgram": "deepgram", "gnani": "gnani", "hyperverge": "hyperverge", "idfy": "idfy", "signzy": "signzy", "karza": "karza"}
PLAIN_RE = re.compile(r"(?<![a-z0-9])(%s)[._-]?(?:api|base|subscription)?[._-]?(?:key|token|url|endpoint|model)(?![a-z])" % "|".join(PLAIN_NAMES), re.I)
PACKAGE_RE = re.compile(r"(?<![\w@/.-])(%s)(?![\w/-]|\.\w)" % "|".join(sorted((re.escape(p) for p in PACKAGES), key=len, reverse=True)), re.I)

PY_FROM = re.compile(r"^\s*(?:>>>\s*)?from\s+([\w.]+)\s+import\s+(.+)")
PY_IMPORT = re.compile(r"^\s*import\s+([\w., ]+)")
JS_IMPORT = re.compile(r"""(?:\bfrom\s*|\brequire\(\s*|\bimport\s*\(?\s*)["']([^"']+)["']""")
DOT_IMPORT = re.compile(r"^\s*(?:global\s+)?(?:import|using)\s+(?:static\s+)?([\w.]+)")
GO_IMPORT = re.compile(r"""^\s*(?:import\s+)?(?:[\w.]+\s+)?"([\w./-]+)"\s*$""")
R_IMPORT = re.compile(r"\b(?:library|require)\(\s*[\"']?([\w.]+)|\b([\w.]+)::")
USES_MODEL = re.compile(r"\.(?:fit|predict|predict_proba|transform_predict)\s*\(|\b(?:load_model|xgb\.train|lgb\.train)\s*\(|\bpredict\s*\(")

LOG_QUICK = re.compile("|".join(sorted({re.escape(h) for h in HOSTS} | {r"aiplatform\.googleapis", "bedrock", r"\.sagemaker\.", "rekognition", "textract", "comprehend", "transcribe", "polly", "lex"}, key=len, reverse=True)), re.I)
PRIVATE_IP = re.compile(r"(?<![\d.])((?:10\.\d{1,3}|192\.168|172\.(?:1[6-9]|2\d|3[01]))\.\d{1,3}\.\d{1,3})(?![\d.])")
SOURCE_IP = re.compile(r"\b(?:srcip|src_ip|src|source_?ip|client_?ip|c-ip|clientip|cip)[\"']?\s*[=:]\s*[\"']?(\d{1,3}(?:\.\d{1,3}){3})", re.I)
BLOCKED = re.compile(r"""TCP_DENIED|(?:action|act|status|disposition|result|verdict)["']?\s*[=:]\s*["']?(?:block|den|drop|reject|reset)|(?:^|[\s,;|"])(?:blocked|block|deny|denied|drop|dropped|reject|rejected)(?=$|[\s,;|"])""", re.I)
MONTHS = {m: i + 1 for i, m in enumerate("jan feb mar apr may jun jul aug sep oct nov dec".split())}
DAY_ISO = re.compile(r"(?<!\d)(20\d\d)[-/](\d\d)[-/](\d\d)(?!\d)")
DAY_CLF = re.compile(r"(?<!\d)(\d{1,2})[/ -]([A-Za-z]{3})[/ -](20\d\d)(?!\d)")
DAY_EPOCH = re.compile(r"^\s*(1\d{9})(?:\.\d+)?\s")

with open(os.path.abspath(__file__), "rb") as _f:
    ITSELF = _f.read()   # a copy of this file in a scanned folder is not a finding


def clean(text, most=300):
    """Nothing that looks like a person's details or a secret goes into the result."""
    text = re.sub(r"[\x00-\x1f\x7f-\x9f\u200b-\u200f\u2028-\u202e\ufeff\ud800-\udfff]", "", text)
    text = re.sub(r"[\w.+-]+@[\w-]+\.[\w.-]+", "[hidden]", text)
    text = re.sub(r"(?<![A-Za-z0-9])[A-Z]{5}\d{4}[A-Z](?![A-Za-z0-9])", "[hidden]", text)
    text = re.sub(r"\d(?:[ -]?\d){8,}", "[hidden]", text)
    text = re.sub(r"(?<![\w])(?=\w*\d)(?=\w*[A-Za-z])[\w-]{32,}", "[hidden]", text)
    return text[:most]


def service_of_host(host):
    host = host.lower().strip(".")
    parts = host.split(".")
    for i in range(len(parts) - 1):
        key = HOSTS.get(".".join(parts[i:]))
        if key:
            return key
    for pattern, key in HOST_PATTERNS:
        if pattern.match(host):
            return key
    return None


def public_host(host, key):
    """The service's own address. The part before it is the customer's own name for it."""
    host = host.lower()
    for h in BY_KEY[key].get("hosts", []):
        if host == h:
            return h
        if host.endswith("." + h):
            return "an address under " + h
    return clean(host)


def service_of_module(name):
    """The longest known start of an imported name."""
    for sep in (".", "/"):
        parts = name.split(sep)
        for n in range(len(parts), 0, -1):
            key = MODULES.get(sep.join(parts[:n]))
            if key:
                return key
    return None


def imports_in(line, ext):
    if ext in (".py", ".pyw", ".ipynb"):
        m = PY_FROM.match(line)
        if m:
            if m.group(1).startswith("."):
                return []
            names = [x.strip(" ()\\").split(" ")[0] for x in m.group(2).split("#")[0].split(",")]
            return [m.group(1) + "." + n if n and n != "*" else m.group(1) for n in names if n] or [m.group(1)]
        m = PY_IMPORT.match(line)
        return [x.strip().split(" ")[0] for x in m.group(1).split(",") if x.strip()] if m else []
    if ext in (".js", ".jsx", ".mjs", ".cjs", ".ts", ".tsx", ".vue"):
        return JS_IMPORT.findall(line)
    if ext in (".java", ".kt", ".scala", ".groovy", ".cs", ".vb"):
        m = DOT_IMPORT.match(line)
        return [m.group(1)] if m else []
    if ext == ".go":
        m = GO_IMPORT.match(line)
        return [m.group(1)] if m else []
    if ext in (".r", ".rmd"):
        return [a or b for a, b in R_IMPORT.findall(line)]
    return []


def is_comment(line, ext):
    s = line.lstrip()
    if ext in (".py", ".pyw", ".ipynb", ".sh", ".bash", ".yaml", ".yml", ".toml", ".env", ".r", ".rmd", ".rb", ".tf", ".tfvars", ".properties", ".conf", ".cfg", ".ini", ".ps1", ".pl", ".txt", ""):
        return s.startswith("#") or (ext in (".ini", ".cfg", ".conf") and s.startswith(";"))
    if ext == ".sql":
        return s.startswith("--")
    if ext in (".xml", ".config", ".csproj", ".vbproj"):
        return s.startswith("<!--") and "-->" in s and s.rstrip().endswith("-->")
    return s.startswith("//") or s.startswith("/*") or s.startswith("* ")


def decode(raw):
    if raw[:2] in (b"\xff\xfe", b"\xfe\xff"):
        return raw.decode("utf-16", "replace")
    return raw.decode("utf-8-sig", "replace")


class Finder(object):
    def __init__(self):
        self.hits = {}        # (system, service) -> list of hits
        self.models = {}      # (system, service) -> names of AI models
        self.files = {}       # (system, folder, name without version) -> model file
        self.traffic = {}     # service -> what the logs show
        self.log_files = []
        self.uses = set()     # files that train or run a model
        self.cov = {"files_read": 0, "too_large": 0, "could_not_read": 0, "other_kinds_not_opened": 0, "folders_not_read": {}, "links_not_followed": 0, "compiled_archives": 0}
        self.problems = []

    # ── Code and settings ──

    def hit(self, system, key, how, where, what):
        self.hits.setdefault((system, key), []).append({"how": how, "where": where, "what": what})

    def scan_code(self, root, label):
        def failed(err):
            self.cov["could_not_read"] += 1
        marked = {}
        for folder, dirs, names in os.walk(root, onerror=failed):
            rel = os.path.relpath(folder, root).replace(os.sep, "/")
            rel = "" if rel == "." else rel
            keep = []
            for d in sorted(dirs):
                if os.path.islink(os.path.join(folder, d)):
                    self.cov["links_not_followed"] += 1
                elif d.lower() in NOT_OURS:
                    self.cov["folders_not_read"][d.lower()] = self.cov["folders_not_read"].get(d.lower(), 0) + 1
                else:
                    keep.append(d)
            dirs[:] = keep
            # The system is the nearest folder with its own list of dependencies, else the top folder.
            parent = marked.get(os.path.dirname(rel)) if rel else None
            own = any(n.lower() in MARKS or n.lower().endswith((".csproj", ".vbproj")) for n in names)
            marked[rel] = rel if own else parent
            place = marked[rel] if marked[rel] is not None else rel.split("/")[0]
            system = label + ("/" + place if place else "")
            for n in sorted(names):
                self.one_file(os.path.join(folder, n), (label + "/" + rel if rel else label) + "/" + n, n, system)

    def one_file(self, path, shown, name, system):
        low = name.lower()
        ext = os.path.splitext(low)[1]
        if low == ".env" or low.startswith(".env."):
            ext = ".env"
        try:
            if os.path.islink(path):
                self.cov["links_not_followed"] += 1
                return
            if not os.path.isfile(path):
                return
            if ext in MODEL_FILES:
                self.model_file(path, shown, name, ext, system)
                return
            manifest = re.match(r"requirements.*\.txt$|environment\.ya?ml$", low) is not None
            if ext in (".jar", ".war", ".ear", ".dll", ".exe", ".pyc", ".zip"):
                self.cov["compiled_archives"] += 1
                return
            if low in LOCKS or not (ext in CODE or ext in CONFIG or low in NAMED or manifest):
                self.cov["other_kinds_not_opened"] += 1
                return
            if os.path.getsize(path) > MAX_FILE and ext != ".ipynb":
                self.cov["too_large"] += 1
                if len(self.problems) < 20:
                    self.problems.append("Not read, larger than 2 MB: " + clean(shown))
                return
            with open(path, "rb") as f:
                raw = f.read(20 * MAX_FILE)
        except (OSError, IOError):
            self.cov["could_not_read"] += 1
            return
        if raw == ITSELF:
            return
        self.cov["files_read"] += 1
        if ext == ".json" and b'"learner"' in raw[:4000] and b'"attributes"' in raw[:4000]:
            self.add_model_file(shown, name, system, "XGBoost", ML, True)
            return
        text = decode(raw)
        if ext == ".ipynb":
            text = self.notebook(text)
        elif low.endswith((".txt", ".model")) and text.startswith("tree\n"):
            self.add_model_file(shown, name, system, "LightGBM", ML, True)
            return
        self.lines(text, shown, low, ext, system, manifest or low in MARKS or ext in (".csproj", ".vbproj", ".gradle", ".mod"))

    def notebook(self, text):
        """Only the code of a notebook. Its results can hold customer data, so they are dropped."""
        try:
            cells = json.loads(text).get("cells", [])
            return "\n".join("".join(c.get("source", [])) for c in cells if c.get("cell_type") == "code")
        except (ValueError, AttributeError, TypeError):
            self.cov["could_not_read"] += 1
            return ""

    def lines(self, text, shown, low, ext, system, manifest):
        library = False
        for n, line in enumerate(text.splitlines(), 1):
            if not line.strip() or is_comment(line, ext):
                continue
            where = clean(shown) + ":" + str(n)
            seen = set()
            for name in imports_in(line, ext):
                key = service_of_module(name)
                if key == "openai" and re.search(r"\bAsyncAzureOpenAI\b|\bAzureOpenAI\b", line):
                    key = "azure-openai"   # the same library, but Microsoft's service
                if key and key not in seen:
                    seen.add(key)
                    library = library or BY_KEY[key]["kind"] == "lib"
                    self.hit(system, key, "import", where, "code uses " + BY_KEY[key]["name"])
            if manifest:
                for m in PACKAGE_RE.finditer(line):
                    key = PACKAGES[m.group(1).lower()]
                    if key not in seen:
                        seen.add(key)
                        self.hit(system, key, "listed", where, "listed as a dependency: " + m.group(1))
            for m in HOST_RE.finditer(line):
                key = service_of_host(m.group(1))
                if key and BY_KEY[key]["kind"] != "staff" and key not in seen:
                    seen.add(key)
                    self.hit(system, key, "address", where, "address of the service: " + public_host(m.group(1), key))
            for pattern, key, only in CODE_PATTERNS:
                if (not only or ext in only) and key not in seen and pattern.search(line):
                    seen.add(key)
                    library = library or BY_KEY[key]["kind"] == "lib"
                    self.hit(system, key, "call", where, "code calls " + BY_KEY[key]["name"])
            for m in SETTING_RE.finditer(line):
                key = SETTING_KEY[m.group(1)]
                if key not in seen:
                    seen.add(key)
                    self.hit(system, key, "setting", where, "a setting named " + clean(m.group(0), 80))
            for m in PLAIN_RE.finditer(line):
                key = PLAIN_NAMES[m.group(1).lower()]
                if key not in seen:
                    seen.add(key)
                    self.hit(system, key, "setting", where, "a setting named " + clean(m.group(0), 80))
            for m in MODEL_RE.finditer(line):
                i = next(i for i in range(len(MODEL_NAMES)) if m.group("m%d" % i))
                self.models.setdefault((system, MODEL_NAMES[i][0]), {}).setdefault(m.group("m%d" % i)[:60], where)
            if library and USES_MODEL.search(line):
                self.uses.add(clean(shown))

    # ── Model files ──

    def model_file(self, path, shown, name, ext, system):
        made, kind, sure = MODEL_FILES[ext]
        if not sure:
            try:
                with open(path, "rb") as f:
                    head = f.read(65536)
            except (OSError, IOError):
                self.cov["could_not_read"] += 1
                head = b""
            for word, lib in INSIDE:
                if word in head:
                    made, sure = lib, True
                    break
        self.add_model_file(shown, name, system, made, kind, sure)

    def add_model_file(self, shown, name, system, made, kind, sure):
        stem = os.path.splitext(name)[0]
        base = re.sub(r"(?:[-_. ]*(?:v|ver|version)?[-_. ]?\d+)+$", "", stem, flags=re.I) or stem
        f = self.files.setdefault((system, os.path.dirname(shown), base.lower()), {"name": base, "made": made, "type": kind, "sure": False, "seen": []})
        if sure and not f["sure"]:
            f.update(made=made, sure=True)
        f["seen"].append(clean(shown))

    # ── Logs ──

    def scan_log(self, path, label):
        info = {"file": clean(label), "lines": 0, "lines_with_names": 0, "ai_lines": 0}
        try:
            with open(path, "rb") as f:
                head = f.read(4)
            wide = head[:2] in (b"\xff\xfe", b"\xfe\xff")
            if head[:2] == b"PK" or head[:4] in (b"\x28\xb5\x2f\xfd", b"\xfd7zX") or head[:3] == b"BZh":
                raise ValueError("packed")
            opener = gzip.open if head[:2] == b"\x1f\x8b" else open
            with opener(path, "rb") as raw:
                f = io.TextIOWrapper(raw, encoding="utf-16" if wide else "utf-8", errors="replace")
                while True:
                    line = f.readline(65536)
                    if not line:
                        break
                    if not line.strip():
                        continue
                    info["lines"] += 1
                    if info["lines"] <= 5000 and HOST_RE.search(line):
                        info["lines_with_names"] += 1
                    if LOG_QUICK.search(line) and self.log_line(line):
                        info["ai_lines"] += 1
        except ValueError:
            self.problems.append("Not read, unpack it first: " + clean(label))
            self.cov["could_not_read"] += 1
            return
        except (OSError, IOError, EOFError):
            self.problems.append("Could not be read to the end: " + clean(label))
            self.cov["could_not_read"] += 1
        if info["lines"] and not info["lines_with_names"]:
            self.problems.append("No site names in this log, only addresses or an unknown format, so it cannot show AI services: " + clean(label))
        self.log_files.append(info)

    def log_line(self, line):
        # What follows a question mark can be anything, such as a search for an AI service.
        line = re.sub(r"\?[^\s\"',;|]*", "", line)
        first = line.find("//")
        found = set()
        for m in HOST_RE.finditer(line):
            # A second web address on the line is the page the visitor came from.
            if line[max(0, m.start() - 2):m.start()] == "//" and m.start() - 2 != first:
                continue
            key = service_of_host(m.group(1))
            if key:
                found.add((key, public_host(m.group(1), key)))
        if not found:
            return False
        src = SOURCE_IP.search(line)
        ip = src.group(1) if src else None
        if not ip:
            p = PRIVATE_IP.search(line)
            ip = p.group(1) if p else None
        machine = ip if ip and PRIVATE_IP.match(ip) else None
        blocked = BLOCKED.search(line) is not None
        day = self.day(line)
        for key in {k for k, _ in found}:
            t = self.traffic.setdefault(key, {"lines": 0, "blocked": 0, "first": None, "last": None, "machines": {}, "hosts": {}})
            t["lines"] += 1
            t["blocked"] += blocked
            for k, h in found:
                if k == key:
                    t["hosts"][h] = t["hosts"].get(h, 0) + 1
            if machine:
                t["machines"][machine] = t["machines"].get(machine, 0) + 1
            if day:
                t["first"] = min(t["first"] or day, day)
                t["last"] = max(t["last"] or day, day)
        return True

    @staticmethod
    def day(line):
        try:
            m = DAY_ISO.search(line)
            if m:
                return datetime.date(int(m.group(1)), int(m.group(2)), int(m.group(3))).isoformat()
            m = DAY_CLF.search(line)
            if m and m.group(2).lower() in MONTHS:
                return datetime.date(int(m.group(3)), MONTHS[m.group(2).lower()], int(m.group(1))).isoformat()
            m = DAY_EPOCH.search(line)
            if m:
                return (datetime.datetime(1970, 1, 1) + datetime.timedelta(seconds=int(m.group(1)))).date().isoformat()
        except ValueError:
            pass
        return None

    # ── The list ──

    def result(self):
        rows = []
        for (system, owner), names in self.models.items():
            # The model belongs to whichever service in this system reaches it.
            key = next((k for k in [owner] + SAME_MAKER.get(owner, []) if (system, k) in self.hits), None)
            if not key:
                key = owner
                for name, where in names.items():
                    self.hit(system, key, "name", where, "the name of a model: " + name)
            names["_"] = key
        named = {}
        for (system, _), names in self.models.items():
            named.setdefault((system, names["_"]), []).extend(k for k in names if k != "_")

        with_files = {k[0] for k in self.files}
        libs = {}
        for (system, key), hits in sorted(self.hits.items()):
            s = BY_KEY[key]
            if s["kind"] == "lib":
                libs.setdefault(system, []).append((s, hits))
                continue
            used = [h for h in hits if h["how"] in ("import", "call", "address")]
            only_tests = used and all(re.search(r"(?:^|/)(?:tests?|__tests__|spec|examples?|samples?)/|[._]test\.|/test_", h["where"]) for h in used)
            place = clean(system, 120)
            if s["kind"] == "vendor":
                sure, why = "Possible", "This company's products may use AI, such as face match or document checks. Ask which ones you use."
            elif used and not only_tests:
                sure, why = "Likely", "Code or settings in this folder call it."
            elif used:
                sure, why = "Possible", "Seen only in tests or examples."
            elif any(h["how"] == "listed" for h in hits):
                sure, why = "Possible", "Listed as a dependency, but no code that uses it was seen."
            else:
                sure, why = "Possible", "Only a setting or a model name was seen, no code that uses it."
            name = ("AI agent in %s (%s)" if s["type"] == AGENT else "%s in %s")
            rows.append(self.row("code|" + key + "|" + system, name % ((place, s["name"]) if s["type"] == AGENT else (s["name"], place)), s["type"], s["name"], system, sure, why, used + [h for h in hits if h not in used], sorted(set(named.get((system, key), [])))))

        for system, found in sorted(libs.items()):
            uses = sorted({h["where"].rsplit(":", 1)[0] for _, hits in found for h in hits} & self.uses)
            names = ", ".join(s["name"] for s, _ in found)
            if system in with_files:
                continue
            hits = sorted((h for _, hs in found for h in hs), key=lambda h: (h["where"].rsplit(":", 1)[0] not in uses, h["how"] != "import"))
            called = uses or any(h["how"] == "call" for h in hits)
            types = {s["type"] for s, _ in found}
            rows.append(self.row("lib||" + system, "Model code in %s (%s)" % (clean(system, 120), names), types.pop() if len(types) == 1 else ML, names, system,
                                 "Likely" if called else "Possible",
                                 "Code here trains or runs a model, but no saved model file was seen. It may be more than one model." if called else "A modelling library is used or listed here. It may be only analysis.", hits, []))

        for (system, folder, _), f in sorted(self.files.items()):
            n = sum(len(hits) for _, hits in libs.get(system, []))
            why = "A saved model file." if f["sure"] else "A file of a kind that often holds a model. It may be something else."
            if n:
                why += " Code in the same folder uses %s, so ask if there are more models." % ", ".join(s["name"] for s, _ in libs[system])
            rows.append(self.row("file|" + f["name"].lower() + "|" + folder, "%s, model file in %s" % (clean(f["name"], 100), clean(system, 90)), f["type"], f["made"], system, "Likely" if f["sure"] else "Possible", why,
                                 [{"where": w, "what": "model file, made with " + f["made"] if f["sure"] else "file, " + f["made"]} for w in sorted(f["seen"])], []))

        in_code = {}
        for r in rows:
            in_code.setdefault(r["service"], []).append(r["id"])
        for key, t in sorted(self.traffic.items()):
            s = BY_KEY[key]
            all_blocked = t["blocked"] == t["lines"]
            days = "" if not t["first"] else " on " + t["first"] if t["first"] == t["last"] else " from %s to %s" % (t["first"], t["last"])
            hits = [{"where": "network logs", "what": "%s: %d log line%s" % (h, n, "" if n == 1 else "s")} for h, n in sorted(t["hosts"].items(), key=lambda x: -x[1])]
            hits += [{"where": "machine " + ip, "what": "%d log line%s" % (n, "" if n == 1 else "s")} for ip, n in sorted(t["machines"].items(), key=lambda x: (-x[1], x[0]))]
            why = "%d log line%s%s." % (t["lines"], "" if t["lines"] == 1 else "s", days)
            if t["blocked"]:
                why += " All were blocked." if all_blocked else " %d were blocked." % t["blocked"]
            if s["kind"] == "staff":
                why += " A website that people use, so it may be staff."
            if s["kind"] == "vendor":
                why += " This company's products may use AI. Ask which ones you use."
            same = in_code.get(s["name"], [])
            if same:
                why += " May be the same as %s." % ", ".join(same[:5])
            rows.append(self.row("log|" + key, "%s, %s" % (s["name"], "opened from your network" if s["kind"] == "staff" else "called from your network"), s["type"], s["name"], None,
                                 "Possible" if all_blocked or s["kind"] == "vendor" else "Likely", why, hits, []))
        for r in rows:
            s = next((x for x in SERVICES if x["name"] == r["service"]), {})
            # Who runs it, for a service. A library is not a vendor.
            r["provider"] = r["service"] if s.get("kind") in ("api", "vendor", "staff") and (s.get("hosts") or s.get("host_re")) else None
        rows.sort(key=lambda r: (r["sure"] != "Likely", r["name"].lower()))
        return rows

    @staticmethod
    def row(seed, name, kind, service, system, sure, why, hits, models):
        return {
            "id": "AI-" + hashlib.sha256(seed.encode("utf-8", "replace")).hexdigest()[:10].upper(), "name": clean(name, 200), "type": kind, "service": clean(service, 200), "models": [m for m in models][:10],
            "system": clean(system, 200) if system else None, "sure": sure, "why": clean(why, 600),
            "evidence": [{"where": h["where"][:300], "what": h["what"][:200]} for h in hits[:MAX_EVIDENCE]], "more": max(0, len(hits) - MAX_EVIDENCE),
        }


def safe_cell(v):
    """Excel runs a cell that starts with one of these as a formula."""
    v = str(v if v is not None else "")
    return "'" + v if v[:1] in ("=", "+", "-", "@", "\t", "\r") else v


def inside(path, folder):
    try:
        return os.path.commonpath([os.path.realpath(path), os.path.realpath(folder)]) == os.path.realpath(folder)
    except ValueError:
        return False


def main(argv=None):
    p = argparse.ArgumentParser(description="Lists places where AI models and agents are probably in use. It only reads, and it has no code that can connect to a network.")
    p.add_argument("--code", action="append", default=[], metavar="FOLDER", help="a folder with code and settings; repeat for more")
    p.add_argument("--logs", action="append", default=[], metavar="FILE", help="a proxy, firewall or DNS log, plain or .gz, or a folder of them; repeat for more")
    p.add_argument("--out", default=".", metavar="FOLDER", help="where to put the two result files; the current folder if left out")
    a = p.parse_args(argv)
    if not a.code and not a.logs:
        p.error("give at least one --code folder or --logs file")
    for x in a.code:
        if not os.path.isdir(x):
            p.error("not a folder: " + x)
        if inside(a.out, x):
            p.error("choose an --out folder that is outside " + x + ", because nothing is written in a folder that is scanned")
    for x in a.logs:
        if not os.path.exists(x):
            p.error("not found: " + x)
        if os.path.isdir(x) and inside(a.out, x):
            p.error("choose an --out folder that is outside " + x + ", because nothing is written in a folder that is scanned")
    if not os.path.isdir(a.out):
        p.error("the --out folder does not exist: " + a.out)

    f = Finder()
    roots = list(dict.fromkeys(os.path.realpath(x) for x in a.code))
    roots = [r for r in roots if not any(r != o and inside(r, o) for o in roots)]
    names = [os.path.basename(r) or r for r in roots]
    labels = [n if names.count(n) == 1 else r.replace(os.sep, "/") for n, r in zip(names, roots)]
    for root, label in zip(roots, labels):
        f.scan_code(root, label)
    logs = {}
    for x in a.logs:
        if os.path.isdir(x):
            for folder, dirs, files in os.walk(x):
                dirs.sort()
                for n in sorted(files):
                    logs[os.path.realpath(os.path.join(folder, n))] = os.path.relpath(os.path.join(folder, n), x).replace(os.sep, "/")
        else:
            logs[os.path.realpath(x)] = os.path.basename(x)
    for path, label in logs.items():
        f.scan_log(path, label)

    rows = f.result()
    skipped = f.cov["folders_not_read"]
    result = {
        "tool": "halvor-ai-finder", "format": FORMAT, "version": VERSION, "made_on": datetime.date.today().isoformat(),
        "looked_at": {"folders": [clean(x) for x in labels], "logs": f.log_files[:200], "log_files": len(f.log_files), **f.cov, "folders_not_read": skipped},
        "problems": f.problems[:100], "cannot": CANNOT, "found": rows,
    }
    out_json, out_csv = os.path.join(a.out, "ai-finder-result.json"), os.path.join(a.out, "ai-finder-result.csv")
    with open(out_json, "w", encoding="utf-8") as h:
        json.dump(result, h, ensure_ascii=False, indent=1)
    with open(out_csv, "w", encoding="utf-8-sig", newline="") as h:
        w = csv.writer(h)
        w.writerow(["Finder ID", "What was found", "How sure", "Type", "Service or library", "AI models named", "Where", "Why", "Evidence"])
        for r in rows:
            w.writerow([safe_cell(v) for v in (r["id"], r["name"], r["sure"], r["type"], r["service"], ", ".join(r["models"]), r["system"] or "Network logs", r["why"],
                                               "\n".join("%s: %s" % (e["where"], e["what"]) for e in r["evidence"]) + ("\nand %d more" % r["more"] if r["more"] else ""))])

    say = lambda s="": sys.stdout.write((s + "\n").encode(sys.stdout.encoding or "utf-8", "replace").decode(sys.stdout.encoding or "utf-8", "replace"))
    likely = sum(r["sure"] == "Likely" for r in rows)
    say("Found %d: %d likely, %d possible. A person has to confirm each one." % (len(rows), likely, len(rows) - likely))
    say()
    for r in rows:
        say("  %-8s  %s" % (r["sure"], r["name"]))
        for e in r["evidence"][:2]:
            say("            %s: %s" % (e["where"], e["what"]))
    say()
    c = f.cov
    say("Looked at: %d code and settings files, and %d log files with %d lines." % (c["files_read"], len(f.log_files), sum(x["lines"] for x in f.log_files)))
    say("Not read: files of other kinds %d, programs or archives %d, too large %d, no access or damaged %d, links %d." % (c["other_kinds_not_opened"], c["compiled_archives"], c["too_large"], c["could_not_read"], c["links_not_followed"]))
    if skipped:
        say("Folders left out, other people's code: " + ", ".join("%s (%d)" % x for x in sorted(skipped.items())))
    for x in f.problems[:20]:
        say("Note: " + x)
    say()
    say("It cannot find:")
    for x in CANNOT:
        say("  - " + x)
    say()
    say("Result: " + out_csv)
    say("For Halvor: " + out_json)
    return 0


if __name__ == "__main__":
    sys.exit(main())
