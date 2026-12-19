import os
import re
import tempfile
from pathlib import Path


from engine.app import normalize, process


def process_audio(job):
    action, project_id = job["action"], job["id"]
    if not re.fullmatch(r"[a-f0-9]{32}", project_id):
        raise ValueError("Invalid project ID")
    prefix = f"projects/{project_id}/"
    if "transfer" in job:
        from urllib.request import Request, urlopen
        from shutil import copyfileobj

        def transfer(path, method, data=None):
            url = job["transfer"] + "/" + path.removeprefix(prefix) + "?" + job["transferQuery"]
            headers = {"User-Agent": "Overdub-Audio/1.0"}
            if data is not None:
                headers["Content-Length"] = str(os.fstat(data.fileno()).st_size)
            return urlopen(Request(url, method=method, data=data, headers=headers), timeout=300)

        def download(path, dest):
            with transfer(path, "GET") as response, Path(dest).open("wb") as out:
                copyfileobj(response, out)

        def upload(source, path):
            with Path(source).open("rb") as data, transfer(path, "PUT", data):
                pass

        def delete(path):
            with transfer(path, "DELETE"):
                pass
    else:
        import boto3

        bucket = os.environ["R2_BUCKET"]
        storage = boto3.client("s3", endpoint_url=os.environ["R2_ENDPOINT"], region_name="auto")
        def download(path, dest):
            storage.download_file(bucket, path, str(dest))
        def upload(source, path):
            storage.upload_file(str(source), bucket, path)
        def delete(path):
            storage.delete_object(Bucket=bucket, Key=path)
    with tempfile.TemporaryDirectory() as work:
        root = Path(work) / project_id
        for name in ("assets", "exports"):
            (root / name).mkdir(parents=True)
        if action == "import":
            source = root / ("upload" + Path(job["filename"]).suffix)
            upload_key = job["inputKey"]
            if not re.fullmatch(re.escape(prefix) + r"uploads/[a-f0-9-]{36}", upload_key):
                raise ValueError("Invalid upload key")
            download(upload_key, source)
            result = normalize(root, source, job["filename"])
            assets = [result]
        else:
            payload = job["payload"]
            if action in ("preview", "master"):
                project = payload["project"]
                if project["masterPlugins"] or any(track["plugins"] for track in project["tracks"]):
                    raise ValueError("Render projects with native plugins in the local engine")
                clips = []
                for track in project["tracks"]:
                    clips.extend(track["clips"])
            elif action in ("stems", "cleanup"):
                clips = [payload["clip"]]
            else:
                raise ValueError("Invalid action")
            ids = {clip[field] for clip in clips for field in ("assetId", "cleanedAssetId") if clip.get(field)}
            for asset_id in ids:
                if not re.fullmatch(r"[a-f0-9]{32}", asset_id):
                    raise ValueError("Invalid asset ID")
                path = f"assets/{asset_id}.wav"
                download(prefix + path, root / path)
            result = process(root, action, payload, {})
            assets = result if action == "stems" else [result] if action == "cleanup" else []
            if action in ("preview", "master"):
                for path in (root / "exports").iterdir():
                    upload(path, prefix + "exports/" + path.name)
        for asset in assets:
            path = asset["filePath"]
            upload(root / path, prefix + path)
            asset["url"] = f"/api/projects/{project_id}/{path}"
        if action == "import":
            delete(upload_key)
        return result

