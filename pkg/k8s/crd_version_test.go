package k8s

import (
	v1 "k8s.io/apiextensions-apiserver/pkg/apis/apiextensions/v1"
	"reflect"
	"testing"
)

func TestCRDVersionInfo(t *testing.T) {
	crd := &v1.CustomResourceDefinition{Spec: v1.CustomResourceDefinitionSpec{
		Scope: v1.NamespaceScoped,
		Versions: []v1.CustomResourceDefinitionVersion{
			{Name: "v1alpha1", Storage: true, Served: false},
			{Name: "v1beta1", Served: true},
			{Name: "v1", Served: true, AdditionalPrinterColumns: []v1.CustomResourceColumnDefinition{{Name: "State", JSONPath: ".status.phase"}}},
		},
	}}
	got, err := resolveCRDVersion(crd, "v1")
	if err != nil || !got.Namespaced || !reflect.DeepEqual(got.Served, []string{"v1beta1", "v1"}) || got.Storage != "v1alpha1" || len(got.Columns) != 1 || got.Columns[0].Name != "State" {
		t.Fatalf("unexpected view %#v, %v", got, err)
	}
	if _, err := resolveCRDVersion(crd, "v1alpha1"); err == nil {
		t.Fatal("expected unserved version to fail")
	}
}
