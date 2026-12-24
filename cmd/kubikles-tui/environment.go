package main

import (
	"fmt"
	v1 "k8s.io/api/core/v1"
)

func volumeFact(v v1.Volume, ns string) fact {
	f := info("Volume", v.Name)
	switch {
	case v.Secret != nil:
		return f.to("Secrets", ns, v.Secret.SecretName)
	case v.ConfigMap != nil:
		return f.to("ConfigMaps", ns, v.ConfigMap.Name)
	case v.PersistentVolumeClaim != nil:
		return f.to("PVCs", ns, v.PersistentVolumeClaim.ClaimName)
	}
	return f
}
func (b *inspectorText) environment(c v1.Container, ns, title string) {
	b.line("-- %-24s  VALUE / SOURCE", title)
	entry := func(key, value string, t location, style string) {
		if len(key) > 25 {
			b.line("  %s", key)
			key = ""
		}
		fmt.Fprintf(b, "  %-25s", key)
		if t.name == "" {
			b.WriteString("  ")
		}
		if value == "" {
			b.WriteString("(empty)")
		}
		b.paint(value, style, t)
		b.WriteByte('\n')
	}
	for _, v := range c.Env {
		s := v.ValueFrom
		switch {
		case s == nil:
			entry(v.Name, v.Value, location{}, "32")
		case s.SecretKeyRef != nil:
			r := s.SecretKeyRef
			entry(v.Name, "Secret "+r.Name+"/"+r.Key+" (masked)", location{"Secrets", ns, r.Name}, "33")
		case s.ConfigMapKeyRef != nil:
			r := s.ConfigMapKeyRef
			entry(v.Name, "ConfigMap "+r.Name+"/"+r.Key, location{"ConfigMaps", ns, r.Name}, "36")
		case s.FieldRef != nil:
			entry(v.Name, "Field "+s.FieldRef.FieldPath, location{}, "35")
		case s.ResourceFieldRef != nil:
			entry(v.Name, "Resource "+s.ResourceFieldRef.ContainerName+"/"+s.ResourceFieldRef.Resource+" / "+s.ResourceFieldRef.Divisor.String(), location{}, "35")
		default:
			entry(v.Name, asYAML(s), location{}, "35")
		}
	}
	for _, ref := range c.EnvFrom {
		if s := ref.SecretRef; s != nil {
			entry(ref.Prefix+"*", "Secret "+s.Name+" (masked)", location{"Secrets", ns, s.Name}, "33")
		}
		if cm := ref.ConfigMapRef; cm != nil {
			entry(ref.Prefix+"*", "ConfigMap "+cm.Name, location{"ConfigMaps", ns, cm.Name}, "36")
		}
	}
	if len(c.Env)+len(c.EnvFrom) == 0 {
		b.line("  No variables configured")
	}
}
