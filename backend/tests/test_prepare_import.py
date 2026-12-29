import hashlib
import importlib.util
import json
import tempfile
import unittest
import zipfile
from pathlib import Path

spec=importlib.util.spec_from_file_location("prepare_import",Path(__file__).parents[1]/"migration"/"prepare_import.py")
mod=importlib.util.module_from_spec(spec)
spec.loader.exec_module(mod)

U="11111111-1111-4111-8111-111111111111"
W="22222222-2222-4222-8222-222222222222"
J="33333333-3333-4333-8333-333333333333"
F="44444444-4444-4444-8444-444444444444"
DATE="2026-12-29T12:00:00-03:00"

def fixture():
    data={k:[] for k in mod.KEYS}
    data["accounts_without_secrets"]=[dict(id=U,email="demo@example.invalid",created_at=DATE,email_confirmed_at=DATE,updated_at=DATE,invited_at=None,banned_until=None,deleted_at=None)]
    w=dict.fromkeys(mod.TABLES["workshops"].split())
    w.update(id=W,name="Taller de prueba",created_by=U,created_at=DATE,logo_path=W+"/logo.png")
    data["workshops"]=[w]
    data["workshop_members"]=[dict(workshop_id=W,user_id=U,role="owner")]
    j=dict.fromkeys(mod.TABLES["jobs"].split())
    j.update(id=J,workshop_id=W,local_id="local1",status="Borrador",payload={"test":"O'Brien; DROP TABLE users;"},revision=1,created_at=DATE,updated_at=DATE)
    data["jobs"]=[j]
    blob=b"\x89PNG\r\n\x1a\nfixture"
    data["storage_manifest"]=[dict(id=F,bucket="workshop-logos",name=w["logo_path"],size=str(len(blob)),etag=None)]
    return data,blob

def make_zip(path,data,blob,corrupt=False):
    files={"datos.json":json.dumps(data).encode(),"storage/"+F+".bin":blob}
    control={"project":mod.PROJECT,"counts":{k:len(v) for k,v in data.items()},"sha256":{k:hashlib.sha256(v).hexdigest() for k,v in files.items()}}
    if corrupt: control["sha256"]["datos.json"]="0"*64
    with zipfile.ZipFile(path,"w") as z:
        for name,body in files.items(): z.writestr(name,body)
        z.writestr("control.json",json.dumps(control))

class ImportTest(unittest.TestCase):
    def check_fixture(self,change=None,corrupt=False,valid=True):
        with tempfile.TemporaryDirectory() as d:
            archive=Path(d)/"fixture.zip"
            data,blob=fixture()
            if change: change(data)
            make_zip(archive,data,blob,corrupt)
            if not valid:
                with self.assertRaises(ValueError):mod.prepare(archive)
                return
            counts,sql,files=mod.prepare(archive)
            self.assertEqual(counts["jobs"],1)
            self.assertEqual(counts["storage_manifest"],1)
            self.assertIn("START TRANSACTION;",sql)
            self.assertIn("INSERT INTO users",sql)
            self.assertNotIn("DROP TABLE",sql)
            self.assertNotIn("demo@example.invalid",sql)
            self.assertIn("pending_reset".encode().hex(),sql)
            self.assertIn("2026-12-29 15:00:00.000000".encode().hex(),sql)
            self.assertEqual(len(files),1)
    def test_valid(self): self.check_fixture()
    def test_corrupt(self): self.check_fixture(corrupt=True,valid=False)
    def test_cross_tenant(self): self.check_fixture(lambda d:d["jobs"][0].update(workshop_id=F),valid=False)
    def test_secret(self): self.check_fixture(lambda d:d["jobs"][0]["payload"].update(password="dummy"),valid=False)
    def test_path(self): self.check_fixture(lambda d:d["storage_manifest"][0].update(name=W+"/../logo.png"),valid=False)

if __name__=="__main__": unittest.main()
