# Alpha Tross - Shared DB connection (MongoDB Atlas)
# Reuses connection across warm Lambda invocations.

import os
from pymongo import MongoClient

_client = None

def get_db():
    global _client
    if _client is None:
        uri = os.environ["ATLAS_URI"]
        _client = MongoClient(uri, maxPoolSize=5, serverSelectionTimeoutMS=5000)
    return _client["alpha_tross"]
