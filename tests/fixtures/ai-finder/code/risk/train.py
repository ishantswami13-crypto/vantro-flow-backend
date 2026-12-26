import joblib
import xgboost as xgb
from sklearn.linear_model import LogisticRegression

def train(x, y):
    model = LogisticRegression().fit(x, y)
    joblib.dump(model, "models/pd_scorecard_v3.pkl")
    return model
